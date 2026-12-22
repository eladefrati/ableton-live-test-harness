// An Audio Unit effect that passes its input through, for checks/context-menu.js: a plug-in
// whose editor (menu-plugin-view.swift) opens a native context menu, which no Mac has by
// default (ADR-0024). This file is the component: the AudioComponentPlugInInterface an Audio
// Unit host calls, written out by hand so that nothing has to be fetched to build it. It
// publishes four parameters, which the editor sets and a check reads through the host:
//
//   Pick          the row last picked in the menu: None, Alpha, Beta or Gamma
//   Open ms       how long the last menu was open, as the editor measured it
//   Menus         how many menus the editor has opened
//   Right-Clicks  how many right-clicks the editor has received, on either of its halves
//
// It has one input bus and one output bus of the same channel count, 32-bit float,
// deinterleaved, and no state but the parameters. The bundle's Info.plist names
// MenuPluginFactory as its factory function (checks/menu-plugin.js writes it).

#include <AudioToolbox/AudioToolbox.h>
#include <CoreFoundation/CoreFoundation.h>
#include <dlfcn.h>
#include <stdlib.h>
#include <string.h>

enum { kPick, kOpenMs, kMenus, kRightClicks, kParameterCount };

static const struct {
    CFStringRef name;
    AudioUnitParameterUnit unit;
    AudioUnitParameterValue min, max, initial;
} PARAMETERS[kParameterCount] = {
    { CFSTR("Pick"), kAudioUnitParameterUnit_Indexed, 0, 3, 0 },
    { CFSTR("Open ms"), kAudioUnitParameterUnit_Milliseconds, 0, 20000, 0 },
    { CFSTR("Menus"), kAudioUnitParameterUnit_Generic, 0, 100, 0 },
    { CFSTR("Right-Clicks"), kAudioUnitParameterUnit_Generic, 0, 100, 0 },
};
// Pick's values, in order. menu-plugin-view.swift shows all but the first as the menu's rows.
static const CFStringRef PICKS[] = { CFSTR("None"), CFSTR("Alpha"), CFSTR("Beta"), CFSTR("Gamma") };

// The editor's class, which the host makes from this bundle (menu-plugin-view.swift).
#define VIEW_CLASS CFSTR("HarnessMenuPluginViewFactory")
// The frames a host may ask for in one render until it says otherwise, as Apple's own units
// start with.
#define DEFAULT_MAX_FRAMES 1156
#define MAX_CHANNELS 64
#define MAX_RENDER_NOTIFIES 16

typedef struct {
    AudioUnitPropertyID id;
    AudioUnitPropertyListenerProc proc;
    void *data;
} Listener;

typedef struct {
    // First, since the host takes the unit's address as the interface's.
    AudioComponentPlugInInterface interface;
    AudioComponentInstance instance;
    Boolean initialized;
    AudioStreamBasicDescription input, output;
    UInt32 maxFrames;
    UInt32 bypass;
    OSStatus lastRenderError;
    AudioUnitParameterValue values[kParameterCount];
    // Where the input comes from: a callback or another unit's output, never both.
    AURenderCallbackStruct callback;
    AudioUnitConnection connection;
    HostCallbackInfo host;
    CFStringRef presetName;
    Listener *listeners;
    UInt32 listenerCount;
    AURenderCallbackStruct notifies[MAX_RENDER_NOTIFIES];
    UInt32 notifyCount;
    // While initialized: a buffer list for pulling the input, and samples for a source that
    // fills the buffers it is handed, maxFrames per channel.
    AudioBufferList *pulled;
    Float32 *samples;
} Unit;

static AudioStreamBasicDescription FormatOf(Float64 rate, UInt32 channels) {
    AudioStreamBasicDescription format = { 0 };
    format.mSampleRate = rate;
    format.mFormatID = kAudioFormatLinearPCM;
    format.mFormatFlags = kAudioFormatFlagsNativeFloatPacked | kAudioFormatFlagIsNonInterleaved;
    format.mBytesPerPacket = sizeof(Float32);
    format.mFramesPerPacket = 1;
    format.mBytesPerFrame = sizeof(Float32);
    format.mChannelsPerFrame = channels;
    format.mBitsPerChannel = 8 * sizeof(Float32);
    return format;
}

// Native 32-bit float, one channel per buffer: deinterleaved, or mono, which is the same.
static Boolean IsValidFormat(const AudioStreamBasicDescription *f) {
    const AudioFormatFlags kinds = kAudioFormatFlagIsFloat | kAudioFormatFlagIsBigEndian | kAudioFormatFlagIsSignedInteger | kAudioFormatFlagIsPacked;
    return f->mFormatID == kAudioFormatLinearPCM
        && (f->mFormatFlags & kinds) == (kAudioFormatFlagIsFloat | kAudioFormatFlagIsPacked)
        && ((f->mFormatFlags & kAudioFormatFlagIsNonInterleaved) || f->mChannelsPerFrame == 1)
        && f->mBitsPerChannel == 8 * sizeof(Float32) && f->mBytesPerFrame == sizeof(Float32)
        && f->mBytesPerPacket == sizeof(Float32) && f->mFramesPerPacket == 1
        && f->mChannelsPerFrame >= 1 && f->mChannelsPerFrame <= MAX_CHANNELS && f->mSampleRate > 0;
}

// The format of a scope's one bus. The global scope's is the output's.
static OSStatus FormatAt(Unit *unit, AudioUnitScope scope, AudioUnitElement element, AudioStreamBasicDescription **format) {
    if (scope != kAudioUnitScope_Input && scope != kAudioUnitScope_Output && scope != kAudioUnitScope_Global) return kAudioUnitErr_InvalidScope;
    if (element != 0) return kAudioUnitErr_InvalidElement;
    *format = scope == kAudioUnitScope_Input ? &unit->input : &unit->output;
    return noErr;
}

static void Changed(Unit *unit, AudioUnitPropertyID id, AudioUnitScope scope, AudioUnitElement element) {
    for (UInt32 i = 0; i < unit->listenerCount; i++) {
        if (unit->listeners[i].id == id) unit->listeners[i].proc(unit->listeners[i].data, unit->instance, id, scope, element);
    }
}

// A format is set only before the unit is initialized. One equal to the bus's own is taken
// at any time.
static OSStatus SetFormat(Unit *unit, AudioUnitScope scope, AudioUnitElement element, const AudioStreamBasicDescription *wanted) {
    AudioStreamBasicDescription *format;
    OSStatus status = FormatAt(unit, scope, element, &format);
    if (status != noErr) return status;
    if (memcmp(format, wanted, sizeof(*format)) == 0) return noErr;
    if (!IsValidFormat(wanted)) return kAudioUnitErr_FormatNotSupported;
    if (unit->initialized) return kAudioUnitErr_PropertyNotWritable;
    *format = *wanted;
    Changed(unit, kAudioUnitProperty_StreamFormat, scope, element);
    return noErr;
}

// The bundle this code was loaded from: three folders up from its executable
// (<bundle>/Contents/MacOS/<executable>).
static CFURLRef CopyBundleURL(void) {
    Dl_info info;
    if (!dladdr(&CopyBundleURL, &info) || !info.dli_fname) return NULL;
    CFURLRef url = CFURLCreateFromFileSystemRepresentation(NULL, (const UInt8 *)info.dli_fname, (CFIndex)strlen(info.dli_fname), false);
    for (int up = 0; url && up < 3; up++) {
        CFURLRef parent = CFURLCreateCopyDeletingLastPathComponent(NULL, url);
        CFRelease(url);
        url = parent;
    }
    return url;
}

static void SetNumber(CFMutableDictionaryRef dictionary, CFStringRef key, SInt32 value) {
    CFNumberRef number = CFNumberCreate(NULL, kCFNumberSInt32Type, &value);
    CFDictionarySetValue(dictionary, key, number);
    CFRelease(number);
}

static Boolean GetNumber(CFDictionaryRef dictionary, CFStringRef key, SInt32 *value) {
    CFTypeRef number = CFDictionaryGetValue(dictionary, key);
    return number && CFGetTypeID(number) == CFNumberGetTypeID() && CFNumberGetValue(number, kCFNumberSInt32Type, value);
}

// The unit's state as a host saves it: the component's codes, and the parameters' values as
// big-endian floats in the order of their IDs.
static CFDictionaryRef CopyState(Unit *unit) {
    AudioComponentDescription codes = { 0 };
    AudioComponentGetDescription(AudioComponentInstanceGetComponent(unit->instance), &codes);
    CFMutableDictionaryRef state = CFDictionaryCreateMutable(NULL, 0, &kCFTypeDictionaryKeyCallBacks, &kCFTypeDictionaryValueCallBacks);
    SetNumber(state, CFSTR(kAUPresetVersionKey), 0);
    SetNumber(state, CFSTR(kAUPresetTypeKey), (SInt32)codes.componentType);
    SetNumber(state, CFSTR(kAUPresetSubtypeKey), (SInt32)codes.componentSubType);
    SetNumber(state, CFSTR(kAUPresetManufacturerKey), (SInt32)codes.componentManufacturer);
    CFSwappedFloat32 values[kParameterCount];
    for (int i = 0; i < kParameterCount; i++) values[i] = CFConvertFloat32HostToSwapped(unit->values[i]);
    CFDataRef data = CFDataCreate(NULL, (const UInt8 *)values, sizeof(values));
    CFDictionarySetValue(state, CFSTR(kAUPresetDataKey), data);
    CFRelease(data);
    CFDictionarySetValue(state, CFSTR(kAUPresetNameKey), unit->presetName);
    return state;
}

// Takes a state CopyState made for this component; any other is refused, changing nothing.
static OSStatus RestoreState(Unit *unit, CFTypeRef state) {
    if (!state || CFGetTypeID(state) != CFDictionaryGetTypeID()) return kAudioUnitErr_InvalidPropertyValue;
    AudioComponentDescription codes = { 0 };
    AudioComponentGetDescription(AudioComponentInstanceGetComponent(unit->instance), &codes);
    SInt32 type, subtype, maker;
    if (!GetNumber(state, CFSTR(kAUPresetTypeKey), &type) || !GetNumber(state, CFSTR(kAUPresetSubtypeKey), &subtype)
        || !GetNumber(state, CFSTR(kAUPresetManufacturerKey), &maker) || (OSType)type != codes.componentType
        || (OSType)subtype != codes.componentSubType || (OSType)maker != codes.componentManufacturer) {
        return kAudioUnitErr_InvalidPropertyValue;
    }
    CFTypeRef data = CFDictionaryGetValue(state, CFSTR(kAUPresetDataKey));
    if (!data || CFGetTypeID(data) != CFDataGetTypeID() || CFDataGetLength(data) != (CFIndex)(kParameterCount * sizeof(CFSwappedFloat32))) {
        return kAudioUnitErr_InvalidPropertyValue;
    }
    CFSwappedFloat32 values[kParameterCount];
    CFDataGetBytes(data, CFRangeMake(0, sizeof(values)), (UInt8 *)values);
    for (int i = 0; i < kParameterCount; i++) unit->values[i] = CFConvertFloat32SwappedToHost(values[i]);
    CFTypeRef name = CFDictionaryGetValue(state, CFSTR(kAUPresetNameKey));
    if (name && CFGetTypeID(name) == CFStringGetTypeID()) {
        CFRelease(unit->presetName);
        unit->presetName = CFStringCreateCopy(NULL, name);
    }
    return noErr;
}

// A property's size and whether a host may set it, or why the unit doesn't have it there.
static OSStatus PropertyInfo(Unit *unit, AudioUnitPropertyID id, AudioUnitScope scope, AudioUnitElement element, UInt32 *size, Boolean *writable) {
    AudioStreamBasicDescription *format;
    OSStatus status;
    const Boolean global = scope == kAudioUnitScope_Global;
    switch (id) {
    case kAudioUnitProperty_ClassInfo:
        if (!global) return kAudioUnitErr_InvalidScope;
        *size = sizeof(CFPropertyListRef), *writable = true;
        return noErr;
    case kAudioUnitProperty_MakeConnection:
        if (scope != kAudioUnitScope_Input) return kAudioUnitErr_InvalidScope;
        if (element != 0) return kAudioUnitErr_InvalidElement;
        *size = sizeof(AudioUnitConnection), *writable = true;
        return noErr;
    case kAudioUnitProperty_SetRenderCallback:
        if (scope != kAudioUnitScope_Input) return kAudioUnitErr_InvalidScope;
        if (element != 0) return kAudioUnitErr_InvalidElement;
        *size = sizeof(AURenderCallbackStruct), *writable = true;
        return noErr;
    case kAudioUnitProperty_SampleRate:
        if ((status = FormatAt(unit, scope, element, &format)) != noErr) return status;
        *size = sizeof(Float64), *writable = !unit->initialized;
        return noErr;
    case kAudioUnitProperty_StreamFormat:
        if ((status = FormatAt(unit, scope, element, &format)) != noErr) return status;
        *size = sizeof(AudioStreamBasicDescription), *writable = !unit->initialized;
        return noErr;
    case kAudioUnitProperty_ParameterList:
        // Every parameter is in the global scope; a host asks each scope in turn.
        *size = global ? kParameterCount * sizeof(AudioUnitParameterID) : 0, *writable = false;
        return noErr;
    case kAudioUnitProperty_ParameterInfo:
        // For a parameter's properties, the element is the parameter's ID.
        if (!global) return kAudioUnitErr_InvalidScope;
        if (element >= kParameterCount) return kAudioUnitErr_InvalidParameter;
        *size = sizeof(AudioUnitParameterInfo), *writable = false;
        return noErr;
    case kAudioUnitProperty_ParameterValueStrings:
        if (!global) return kAudioUnitErr_InvalidScope;
        if (element != kPick) return kAudioUnitErr_InvalidProperty;
        *size = sizeof(CFArrayRef), *writable = false;
        return noErr;
    case kAudioUnitProperty_ElementCount:
        if (!global && scope != kAudioUnitScope_Input && scope != kAudioUnitScope_Output) return kAudioUnitErr_InvalidScope;
        *size = sizeof(UInt32), *writable = false;
        return noErr;
    case kAudioUnitProperty_Latency:
    case kAudioUnitProperty_TailTime:
        if (!global) return kAudioUnitErr_InvalidScope;
        *size = sizeof(Float64), *writable = false;
        return noErr;
    case kAudioUnitProperty_MaximumFramesPerSlice:
    case kAudioUnitProperty_BypassEffect:
        if (!global) return kAudioUnitErr_InvalidScope;
        *size = sizeof(UInt32), *writable = true;
        return noErr;
    case kAudioUnitProperty_LastRenderError:
        if (!global) return kAudioUnitErr_InvalidScope;
        *size = sizeof(OSStatus), *writable = false;
        return noErr;
    case kAudioUnitProperty_HostCallbacks:
        if (!global) return kAudioUnitErr_InvalidScope;
        *size = sizeof(HostCallbackInfo), *writable = true;
        return noErr;
    case kAudioUnitProperty_PresentPreset:
        if (!global) return kAudioUnitErr_InvalidScope;
        *size = sizeof(AUPreset), *writable = true;
        return noErr;
    case kAudioUnitProperty_CocoaUI:
        if (!global) return kAudioUnitErr_InvalidScope;
        *size = sizeof(AudioUnitCocoaViewInfo), *writable = false;
        return noErr;
    default:
        return kAudioUnitErr_InvalidProperty;
    }
}

static OSStatus GetPropertyInfo(void *self, AudioUnitPropertyID id, AudioUnitScope scope, AudioUnitElement element, UInt32 *outSize, Boolean *outWritable) {
    UInt32 size = 0;
    Boolean writable = false;
    OSStatus status = PropertyInfo(self, id, scope, element, &size, &writable);
    if (status != noErr) return status;
    if (outSize) *outSize = size;
    if (outWritable) *outWritable = writable;
    return noErr;
}

// Writes the property's value into `out`, which holds the size PropertyInfo gave for it. A
// value that is a Core Foundation object, or holds one, is the caller's to release.
static OSStatus CopyProperty(Unit *unit, AudioUnitPropertyID id, AudioUnitScope scope, AudioUnitElement element, void *out) {
    AudioStreamBasicDescription *format;
    switch (id) {
    case kAudioUnitProperty_ClassInfo:
        *(CFPropertyListRef *)out = CopyState(unit);
        return noErr;
    case kAudioUnitProperty_SampleRate:
        FormatAt(unit, scope, element, &format);
        *(Float64 *)out = format->mSampleRate;
        return noErr;
    case kAudioUnitProperty_StreamFormat:
        FormatAt(unit, scope, element, &format);
        *(AudioStreamBasicDescription *)out = *format;
        return noErr;
    case kAudioUnitProperty_ParameterList:
        if (scope == kAudioUnitScope_Global) {
            for (AudioUnitParameterID i = 0; i < kParameterCount; i++) ((AudioUnitParameterID *)out)[i] = i;
        }
        return noErr;
    case kAudioUnitProperty_ParameterInfo: {
        AudioUnitParameterInfo info = { 0 };
        CFStringGetCString(PARAMETERS[element].name, info.name, sizeof(info.name), kCFStringEncodingUTF8);
        info.cfNameString = PARAMETERS[element].name;
        info.unit = PARAMETERS[element].unit;
        info.minValue = PARAMETERS[element].min;
        info.maxValue = PARAMETERS[element].max;
        info.defaultValue = PARAMETERS[element].initial;
        // The name is a constant, so no flag asks the caller to release it.
        info.flags = kAudioUnitParameterFlag_IsReadable | kAudioUnitParameterFlag_IsWritable | kAudioUnitParameterFlag_HasCFNameString;
        *(AudioUnitParameterInfo *)out = info;
        return noErr;
    }
    case kAudioUnitProperty_ParameterValueStrings:
        *(CFArrayRef *)out = CFArrayCreate(NULL, (const void **)PICKS, sizeof(PICKS) / sizeof(PICKS[0]), &kCFTypeArrayCallBacks);
        return noErr;
    case kAudioUnitProperty_ElementCount:
        *(UInt32 *)out = 1;
        return noErr;
    case kAudioUnitProperty_Latency:
    case kAudioUnitProperty_TailTime:
        *(Float64 *)out = 0;
        return noErr;
    case kAudioUnitProperty_MaximumFramesPerSlice:
        *(UInt32 *)out = unit->maxFrames;
        return noErr;
    case kAudioUnitProperty_BypassEffect:
        *(UInt32 *)out = unit->bypass;
        return noErr;
    case kAudioUnitProperty_LastRenderError:
        // Reading the error clears it.
        *(OSStatus *)out = unit->lastRenderError;
        unit->lastRenderError = noErr;
        return noErr;
    case kAudioUnitProperty_HostCallbacks:
        *(HostCallbackInfo *)out = unit->host;
        return noErr;
    case kAudioUnitProperty_PresentPreset: {
        AUPreset preset = { -1, CFRetain(unit->presetName) };
        *(AUPreset *)out = preset;
        return noErr;
    }
    case kAudioUnitProperty_CocoaUI: {
        CFURLRef bundle = CopyBundleURL();
        if (!bundle) return kAudioUnitErr_InvalidProperty;
        AudioUnitCocoaViewInfo view = { bundle, { CFRetain(VIEW_CLASS) } };
        *(AudioUnitCocoaViewInfo *)out = view;
        return noErr;
    }
    default:
        // The properties with no value to read: MakeConnection and SetRenderCallback.
        return kAudioUnitErr_InvalidProperty;
    }
}

static Boolean HoldsObject(AudioUnitPropertyID id) {
    return id == kAudioUnitProperty_ClassInfo || id == kAudioUnitProperty_ParameterValueStrings
        || id == kAudioUnitProperty_PresentPreset || id == kAudioUnitProperty_CocoaUI;
}

static OSStatus GetProperty(void *self, AudioUnitPropertyID id, AudioUnitScope scope, AudioUnitElement element, void *outData, UInt32 *ioSize) {
    UInt32 size = 0;
    Boolean writable = false;
    OSStatus status = PropertyInfo(self, id, scope, element, &size, &writable);
    if (status != noErr) return status;
    if (!ioSize) return kAudio_ParamError;
    // With nowhere to write, the call asks for the size.
    if (!outData) {
        *ioSize = size;
        return noErr;
    }
    // A caller's buffer too small for the value gets its start, unless the value holds an
    // object, which a cut copy would leak.
    if (*ioSize < size && HoldsObject(id)) return kAudio_ParamError;
    // AudioUnitParameterInfo is the largest of the values.
    _Alignas(AudioUnitParameterInfo) UInt8 value[sizeof(AudioUnitParameterInfo)] = { 0 };
    if (size > sizeof(value)) return kAudio_ParamError;
    if ((status = CopyProperty(self, id, scope, element, value)) != noErr) return status;
    if (*ioSize > size) *ioSize = size;
    memcpy(outData, value, *ioSize);
    return noErr;
}

static OSStatus SetProperty(void *self, AudioUnitPropertyID id, AudioUnitScope scope, AudioUnitElement element, const void *data, UInt32 dataSize) {
    Unit *unit = self;
    UInt32 size = 0;
    Boolean writable = false;
    OSStatus status = PropertyInfo(unit, id, scope, element, &size, &writable);
    if (status != noErr) return status;
    AudioStreamBasicDescription *format;
    switch (id) {
    case kAudioUnitProperty_ClassInfo:
        if (!data || dataSize != size) return kAudioUnitErr_InvalidPropertyValue;
        return RestoreState(unit, *(CFPropertyListRef *)data);
    case kAudioUnitProperty_MakeConnection: {
        if (!data || dataSize != size) return kAudioUnitErr_InvalidPropertyValue;
        AudioUnitConnection connection = *(const AudioUnitConnection *)data;
        if (connection.sourceAudioUnit) {
            // The input takes the format of the output it is connected to.
            AudioStreamBasicDescription source;
            UInt32 sourceSize = sizeof(source);
            status = AudioUnitGetProperty(connection.sourceAudioUnit, kAudioUnitProperty_StreamFormat, kAudioUnitScope_Output,
                                          connection.sourceOutputNumber, &source, &sourceSize);
            if (status != noErr) return status;
            if ((status = SetFormat(unit, kAudioUnitScope_Input, 0, &source)) != noErr) return status;
        }
        unit->connection = connection;
        memset(&unit->callback, 0, sizeof(unit->callback));
        return noErr;
    }
    case kAudioUnitProperty_SetRenderCallback:
        if (!data || dataSize != size) return kAudioUnitErr_InvalidPropertyValue;
        unit->callback = *(const AURenderCallbackStruct *)data;
        memset(&unit->connection, 0, sizeof(unit->connection));
        return noErr;
    case kAudioUnitProperty_SampleRate: {
        if (!data || dataSize != size) return kAudioUnitErr_InvalidPropertyValue;
        FormatAt(unit, scope, element, &format);
        AudioStreamBasicDescription wanted = *format;
        wanted.mSampleRate = *(const Float64 *)data;
        return SetFormat(unit, scope, element, &wanted);
    }
    case kAudioUnitProperty_StreamFormat:
        if (!data || dataSize != size) return kAudioUnitErr_InvalidPropertyValue;
        return SetFormat(unit, scope, element, data);
    case kAudioUnitProperty_MaximumFramesPerSlice:
        if (!data || dataSize != size) return kAudioUnitErr_InvalidPropertyValue;
        if (*(const UInt32 *)data == unit->maxFrames) return noErr;
        if (unit->initialized) return kAudioUnitErr_Initialized;
        unit->maxFrames = *(const UInt32 *)data;
        Changed(unit, id, scope, element);
        return noErr;
    case kAudioUnitProperty_BypassEffect:
        if (!data || dataSize != size) return kAudioUnitErr_InvalidPropertyValue;
        unit->bypass = *(const UInt32 *)data ? 1 : 0;
        Changed(unit, id, scope, element);
        return noErr;
    case kAudioUnitProperty_HostCallbacks:
        // An older host's struct is shorter; what it leaves out stays empty.
        if (!data) return kAudioUnitErr_InvalidPropertyValue;
        memset(&unit->host, 0, sizeof(unit->host));
        memcpy(&unit->host, data, dataSize < size ? dataSize : size);
        return noErr;
    case kAudioUnitProperty_PresentPreset: {
        if (!data || dataSize != size) return kAudioUnitErr_InvalidPropertyValue;
        const AUPreset *preset = data;
        // The unit has no factory presets, so only a user preset, numbered below 0, is taken.
        if (preset->presetNumber >= 0 || !preset->presetName) return kAudioUnitErr_InvalidPropertyValue;
        CFRelease(unit->presetName);
        unit->presetName = CFStringCreateCopy(NULL, preset->presetName);
        Changed(unit, id, scope, element);
        return noErr;
    }
    default:
        return kAudioUnitErr_PropertyNotWritable;
    }
}

static OSStatus AddPropertyListener(void *self, AudioUnitPropertyID id, AudioUnitPropertyListenerProc proc, void *data) {
    Unit *unit = self;
    Listener *listeners = realloc(unit->listeners, (unit->listenerCount + 1) * sizeof(Listener));
    if (!listeners) return kAudio_MemFullError;
    unit->listeners = listeners;
    unit->listeners[unit->listenerCount++] = (Listener){ id, proc, data };
    return noErr;
}

// Removes the listeners of `proc` on the property: those added with `data`, or all of them.
static void RemoveListeners(Unit *unit, AudioUnitPropertyID id, AudioUnitPropertyListenerProc proc, void *data, Boolean anyData) {
    UInt32 kept = 0;
    for (UInt32 i = 0; i < unit->listenerCount; i++) {
        const Listener listener = unit->listeners[i];
        if (listener.id == id && listener.proc == proc && (anyData || listener.data == data)) continue;
        unit->listeners[kept++] = listener;
    }
    unit->listenerCount = kept;
}

static OSStatus RemovePropertyListener(void *self, AudioUnitPropertyID id, AudioUnitPropertyListenerProc proc) {
    RemoveListeners(self, id, proc, NULL, true);
    return noErr;
}

static OSStatus RemovePropertyListenerWithUserData(void *self, AudioUnitPropertyID id, AudioUnitPropertyListenerProc proc, void *data) {
    RemoveListeners(self, id, proc, data, false);
    return noErr;
}

static OSStatus AddRenderNotify(void *self, AURenderCallback proc, void *data) {
    Unit *unit = self;
    if (unit->notifyCount == MAX_RENDER_NOTIFIES) return kAudio_MemFullError;
    unit->notifies[unit->notifyCount++] = (AURenderCallbackStruct){ proc, data };
    return noErr;
}

static OSStatus RemoveRenderNotify(void *self, AURenderCallback proc, void *data) {
    Unit *unit = self;
    UInt32 kept = 0;
    for (UInt32 i = 0; i < unit->notifyCount; i++) {
        const AURenderCallbackStruct notify = unit->notifies[i];
        if (notify.inputProc == proc && notify.inputProcRefCon == data) continue;
        unit->notifies[kept++] = notify;
    }
    unit->notifyCount = kept;
    return noErr;
}

static OSStatus GetParameter(void *self, AudioUnitParameterID id, AudioUnitScope scope, AudioUnitElement element, AudioUnitParameterValue *value) {
    Unit *unit = self;
    if (scope != kAudioUnitScope_Global) return kAudioUnitErr_InvalidScope;
    if (element != 0) return kAudioUnitErr_InvalidElement;
    if (id >= kParameterCount) return kAudioUnitErr_InvalidParameter;
    *value = unit->values[id];
    return noErr;
}

static OSStatus SetParameter(void *self, AudioUnitParameterID id, AudioUnitScope scope, AudioUnitElement element, AudioUnitParameterValue value, UInt32 offset) {
    Unit *unit = self;
    if (scope != kAudioUnitScope_Global) return kAudioUnitErr_InvalidScope;
    if (element != 0) return kAudioUnitErr_InvalidElement;
    if (id >= kParameterCount) return kAudioUnitErr_InvalidParameter;
    unit->values[id] = value;
    return noErr;
}

// Nothing here is heard, so a scheduled change takes its end value at once.
static OSStatus ScheduleParameters(void *self, const AudioUnitParameterEvent *events, UInt32 count) {
    for (UInt32 i = 0; i < count; i++) {
        const AudioUnitParameterEvent *event = &events[i];
        const AudioUnitParameterValue value = event->eventType == kParameterEvent_Ramped
            ? event->eventValues.ramp.endValue : event->eventValues.immediate.value;
        OSStatus status = SetParameter(self, event->parameter, event->scope, event->element, value, 0);
        if (status != noErr) return status;
    }
    return noErr;
}

static OSStatus Initialize(void *self) {
    Unit *unit = self;
    if (unit->initialized) return noErr;
    const UInt32 channels = unit->input.mChannelsPerFrame;
    if (channels != unit->output.mChannelsPerFrame) return kAudioUnitErr_FormatNotSupported;
    unit->pulled = malloc(offsetof(AudioBufferList, mBuffers) + channels * sizeof(AudioBuffer));
    unit->samples = malloc((size_t)channels * unit->maxFrames * sizeof(Float32));
    if (!unit->pulled || !unit->samples) {
        free(unit->pulled), free(unit->samples);
        unit->pulled = NULL, unit->samples = NULL;
        return kAudio_MemFullError;
    }
    unit->initialized = true;
    return noErr;
}

static OSStatus Uninitialize(void *self) {
    Unit *unit = self;
    free(unit->pulled), free(unit->samples);
    unit->pulled = NULL, unit->samples = NULL;
    unit->initialized = false;
    return noErr;
}

static OSStatus Reset(void *self, AudioUnitScope scope, AudioUnitElement element) {
    return noErr;
}

// Pulls `frames` of input, from the callback into the unit's own samples, which the callback
// may fill or replace with buffers of its own, or from the connected unit, which gives its
// buffers.
static OSStatus PullInput(Unit *unit, const AudioTimeStamp *time, UInt32 frames) {
    const UInt32 channels = unit->input.mChannelsPerFrame;
    const Boolean called = unit->callback.inputProc != NULL;
    unit->pulled->mNumberBuffers = channels;
    for (UInt32 i = 0; i < channels; i++) {
        unit->pulled->mBuffers[i].mNumberChannels = 1;
        unit->pulled->mBuffers[i].mDataByteSize = frames * sizeof(Float32);
        unit->pulled->mBuffers[i].mData = called ? unit->samples + (size_t)i * unit->maxFrames : NULL;
    }
    AudioUnitRenderActionFlags flags = 0;
    OSStatus status;
    if (called) status = unit->callback.inputProc(unit->callback.inputProcRefCon, &flags, time, 0, frames, unit->pulled);
    else if (unit->connection.sourceAudioUnit) {
        status = AudioUnitRender(unit->connection.sourceAudioUnit, &flags, time, unit->connection.sourceOutputNumber, frames, unit->pulled);
    } else status = kAudioUnitErr_NoConnection;
    if (status != noErr) return status;
    for (UInt32 i = 0; i < channels; i++) {
        if (!unit->pulled->mBuffers[i].mData) return kAudio_ParamError;
    }
    return noErr;
}

// The output is the input: copied into the buffers the host gave, or the input's own buffers
// where it gave none.
static OSStatus RenderInput(Unit *unit, const AudioTimeStamp *time, UInt32 bus, UInt32 frames, AudioBufferList *io) {
    if (!unit->initialized) return kAudioUnitErr_Uninitialized;
    if (frames > unit->maxFrames) return kAudioUnitErr_TooManyFramesToProcess;
    if (bus != 0) return kAudioUnitErr_InvalidElement;
    if (!io || io->mNumberBuffers != unit->output.mChannelsPerFrame) return kAudio_ParamError;
    OSStatus status = PullInput(unit, time, frames);
    if (status != noErr) return status;
    for (UInt32 i = 0; i < io->mNumberBuffers; i++) {
        const void *input = unit->pulled->mBuffers[i].mData;
        if (!io->mBuffers[i].mData) io->mBuffers[i].mData = (void *)input;
        else if (io->mBuffers[i].mData != input) memcpy(io->mBuffers[i].mData, input, frames * sizeof(Float32));
        io->mBuffers[i].mDataByteSize = frames * sizeof(Float32);
    }
    return noErr;
}

static OSStatus Render(void *self, AudioUnitRenderActionFlags *ioFlags, const AudioTimeStamp *time, UInt32 bus, UInt32 frames, AudioBufferList *io) {
    Unit *unit = self;
    AudioUnitRenderActionFlags none = 0;
    AudioUnitRenderActionFlags *flags = ioFlags ? ioFlags : &none;
    const AudioUnitRenderActionFlags asked = *flags;
    for (UInt32 i = 0; i < unit->notifyCount; i++) {
        *flags = asked | kAudioUnitRenderAction_PreRender;
        unit->notifies[i].inputProc(unit->notifies[i].inputProcRefCon, flags, time, bus, frames, io);
    }
    *flags = asked;
    const OSStatus status = RenderInput(unit, time, bus, frames, io);
    if (status != noErr && unit->lastRenderError == noErr) {
        unit->lastRenderError = status;
        Changed(unit, kAudioUnitProperty_LastRenderError, kAudioUnitScope_Global, 0);
    }
    for (UInt32 i = 0; i < unit->notifyCount; i++) {
        *flags = asked | kAudioUnitRenderAction_PostRender | (status != noErr ? kAudioUnitRenderAction_PostRenderError : 0);
        unit->notifies[i].inputProc(unit->notifies[i].inputProcRefCon, flags, time, bus, frames, io);
    }
    *flags = asked;
    return status;
}

static OSStatus Open(void *self, AudioComponentInstance instance) {
    ((Unit *)self)->instance = instance;
    return noErr;
}

static OSStatus Close(void *self) {
    Unit *unit = self;
    Uninitialize(unit);
    CFRelease(unit->presetName);
    free(unit->listeners);
    free(unit);
    return noErr;
}

// The call the host makes for each selector. One the unit doesn't answer has none.
static AudioComponentMethod Lookup(SInt16 selector) {
    switch (selector) {
    case kAudioUnitInitializeSelect: return (AudioComponentMethod)Initialize;
    case kAudioUnitUninitializeSelect: return (AudioComponentMethod)Uninitialize;
    case kAudioUnitGetPropertyInfoSelect: return (AudioComponentMethod)GetPropertyInfo;
    case kAudioUnitGetPropertySelect: return (AudioComponentMethod)GetProperty;
    case kAudioUnitSetPropertySelect: return (AudioComponentMethod)SetProperty;
    case kAudioUnitAddPropertyListenerSelect: return (AudioComponentMethod)AddPropertyListener;
    case kAudioUnitRemovePropertyListenerSelect: return (AudioComponentMethod)RemovePropertyListener;
    case kAudioUnitRemovePropertyListenerWithUserDataSelect: return (AudioComponentMethod)RemovePropertyListenerWithUserData;
    case kAudioUnitAddRenderNotifySelect: return (AudioComponentMethod)AddRenderNotify;
    case kAudioUnitRemoveRenderNotifySelect: return (AudioComponentMethod)RemoveRenderNotify;
    case kAudioUnitGetParameterSelect: return (AudioComponentMethod)GetParameter;
    case kAudioUnitSetParameterSelect: return (AudioComponentMethod)SetParameter;
    case kAudioUnitScheduleParametersSelect: return (AudioComponentMethod)ScheduleParameters;
    case kAudioUnitRenderSelect: return (AudioComponentMethod)Render;
    case kAudioUnitResetSelect: return (AudioComponentMethod)Reset;
    default: return NULL;
    }
}

// The bundle's factory function: a new unit, as the host's AudioComponentInstanceNew makes
// one, with stereo in and out at 44.1 kHz and every parameter at its default.
__attribute__((visibility("default")))
void *MenuPluginFactory(const AudioComponentDescription *description) {
    Unit *unit = calloc(1, sizeof(Unit));
    if (!unit) return NULL;
    unit->interface.Open = Open;
    unit->interface.Close = Close;
    unit->interface.Lookup = Lookup;
    unit->input = unit->output = FormatOf(44100, 2);
    unit->maxFrames = DEFAULT_MAX_FRAMES;
    unit->presetName = CFSTR("Untitled");
    for (int i = 0; i < kParameterCount; i++) unit->values[i] = PARAMETERS[i].initial;
    return unit;
}
