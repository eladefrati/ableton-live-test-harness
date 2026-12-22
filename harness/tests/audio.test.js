"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { signalTracks } = require("../audio.js");

// A Live whose track 0, a MIDI track, holds the audio effect, and which arms a MIDI track that an
// instrument or an audio effect is put on, as Live does with -EnableArmOnSelection (live-notes.md). `armed` is whether track 0 starts armed.
function fakeLive({ armed = false } = {}) {
  const tracks = [{ name: "home", kind: "midi", arm: armed }];
  const add = (kind) => async (name) => tracks.push({ name, kind, arm: false }) - 1;
  return {
    tracks,
    get: async () => tracks.length,
    trackData: async () => tracks.map(({ arm }) => [arm]),
    set: (object, property, track, value) => { if (property === "arm") tracks[track].arm = Boolean(value); },
    send: () => {},
    sync: async () => {},
    createMidiTrack: add("midi"),
    createAudioTrack: add("audio"),
    loadDevice: async (track) => { tracks[track].arm = true; return 0; },
    placeClip: async () => 0,
    setInputRouting: async () => {},
    moveDevice: async (track, device, target, position) => {
      if (tracks[target].kind === "midi") tracks[target].arm = true;
      return position;
    },
    deleteTracks: async (names, from) => { for (let i = tracks.length - 1; i >= from; i--) if (names.includes(tracks[i].name)) tracks.splice(i, 1); },
  };
}

const EFFECT = { track: 0, device: 0, notes: [], beats: 4 };

test("signalTracks' restore leaves the effect's track disarmed when moving the effect back arms it", async () => {
  const live = fakeLive();
  await (await signalTracks(live, EFFECT)).restore();
  assert.deepEqual(live.tracks, [{ name: "home", kind: "midi", arm: false }]);
});

test("signalTracks' restore leaves a track that was armed before armed", async () => {
  const live = fakeLive({ armed: true });
  await (await signalTracks(live, EFFECT)).restore();
  assert.deepEqual(live.tracks, [{ name: "home", kind: "midi", arm: true }]);
});
