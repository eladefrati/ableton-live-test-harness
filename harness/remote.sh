#!/bin/zsh
# Run a command against Live on another Mac: the host named as "remote" in
# harness/local.json, or LIVE_REMOTE for one run.
#
#   harness/remote.sh [--wait] <repo> <command...>
#
# The repos are the folders beside this harness clone (~/dev for a clone at
# ~/dev/ableton-live-test-harness), and on the remote the folder at the same path under its
# user's home. <repo> is a folder there or one level down, in git or not: "project", or
# "product/repo" for a folder that holds a repo per format; or a git worktree of a repo there,
# at any depth ("project/.worktrees/branch"), whose repo's .git is copied with it, so git works
# in the remote's copy of the worktree. A folder that holds repos without being one ("product")
# is refused. Copies this Mac's working copies of the clone and of
# <repo> to the remote, then runs <command> there in <repo>, with LIVE_HARNESS set to the
# remote's copy of harness/, and exits with its status. The remote may not be able to fetch from this Mac, so code reaches
# it only by this push; working copies, not commits, because checks prove builds before they
# are committed. The remote's own build products (.venv,
# node_modules, __pycache__) and AbletonOSC's logs (/logs/, written by the remote's Live)
# are left alone. Excluded files are neither copied nor deleted, so a project that needs
# them installs them on the remote by hand. A file whose content changed gets the time it was
# copied, and any other keeps its time there, so that a build folder kept on the remote, outside
# <repo>, compiles what changed. The times of a copied build are then put in order with its
# sources' (copied-times.js). Xcode's intermediate files are not copied, and are deleted there.
# A check's logs (tests/live/logs/ at any depth, see run-log.js) are excluded too, and those of
# <repo> moved back to this Mac after the command, and so are the stills and
# videos taken there without a path (harness/captures.js), from the remote's captures folder
# to this Mac's. One run at a time: a run that finds another one going, or a stopped one's
# command, copies and runs nothing, names it, and exits with 75. With --wait it waits for that
# run to end instead, behind those already waiting, and only then copies and runs.
#
#   harness/remote.sh ableton-live-test-harness node harness/doctor.js
#   harness/remote.sh <repo> node tests/live/<check>.js --tempo 97
#
# Who holds the remote's Live: "Running on a second Mac" in harness/README.md.
set -euo pipefail

wait=0
if [[ ${1:-} == --wait ]]; then wait=1; shift; fi
if (( $# < 2 )); then
  print -u2 "usage: harness/remote.sh [--wait] <folder beside the harness clone, or product/repo> <command...>"
  exit 2
fi
repo=$1; shift

# The clone is the folder above harness/, whatever its name; the repos' folder is the one
# holding it. The remote's is the same path under its user's home, so the clone must be
# under this user's home.
clone=${0:A:h:h}
harness=${clone:t}
root=${clone:h}
if [[ $root != $HOME/* ]]; then
  print -u2 "remote.sh: the harness clone must be in a folder under your home folder, got: $clone"
  exit 2
fi
remote_root=${root#$HOME/}

# local.json is not in git (see local.example.json). It is read from the copy this script
# syncs, so the remote gets the file these values came from. plutil fails on a missing
# file, a missing key or bad JSON. All three read as not set.
host=${LIVE_REMOTE:-$(plutil -extract remote raw -o - "$clone/harness/local.json" 2>/dev/null || true)}
if [[ -z $host ]]; then
  print -u2 "remote.sh: no remote host: set \"remote\" in harness/local.json (see harness/local.example.json) or LIVE_REMOTE"
  exit 2
fi

# A .git that is a link counts though its target is missing, as a copy's is on the remote.
is_repo() { [[ -e $1/.git || -L $1/.git || ( -e $1/HEAD && -d $1/objects && -d $1/refs ) ]] }

# Prints why a sync must not start from, or --delete in, folder $1, if it must not. $2 is the
# repos' folder, and $3 is 1 when the folder is in git on this Mac. Links are followed. It runs on
# both Macs, as either's folder can hold what the other's doesn't.
folder_problem() {
  emulate -L zsh
  local folder=${1:A} root=${2:A} in_git=$3 name up held
  if [[ $root/ == $folder/* ]]; then
    print -r -- "$1 holds the repos' folder, $2"
    return
  fi
  if (( in_git )); then
    if [[ ! -d $folder ]] || is_repo $folder; then return; fi
  else
    outside_git_problem $1 $folder $root
  fi
  [[ -d $folder ]] || return 0
  # Folders the sync leaves alone aren't looked in. A bare repo has no .git, but HEAD, objects and
  # refs in the folder itself.
  if ! held=$(find "$folder/" \( -name .venv -o -name node_modules -o -name __pycache__ \) -prune \
      -o -iname .git -print -quit -o -name HEAD -execdir test -d objects -a -d refs \; -print -quit); then
    print -r -- "$1 could not be searched for git repos"
  elif [[ -n $held ]]; then
    print -r -- "$1 holds a git repo, ${${held:h}/\/\///}: give the repo, not a folder that holds repos"
  fi
}

# folder_problem's part for a folder that isn't in git: $1 is its path as given, $2 as resolved,
# and $3 the repos' folder.
outside_git_problem() {
  local folder=$2 root=$3 name up
  # What the sync of a folder leaves alone on the remote (sync), it would delete there when the
  # sync starts inside it. In lower case, as a disk of macOS takes a name in either.
  for name in ${(s:/:)${(L)folder#$root/}}; do
    if [[ $name == (.venv|node_modules|__pycache__|logs) ]]; then
      print -r -- "$1 is in a folder named $name, which is never synced"
      return
    fi
  done
  # The sync keeps a check's logs (tests/live/logs) only as seen from the folder that holds tests,
  # and only that folder's come back.
  up=${folder:h}
  while [[ $up != / && $up != $root ]]; do
    if is_repo $up; then
      print -r -- "$1 is inside a git repo, $up: give the repo"
      return
    fi
    up=${up:h}
  done
  if [[ ${folder#$root/} == */tests(|/live) ]]; then
    print -r -- "$1 can hold a project's check logs: give the folder that holds tests"
  fi
}

# ".", "..", an empty name, or a folder that holds repos would sync (and --delete) a parent of
# a repo on the remote, such as all of its repos, its home, or the other repos of a product. A
# folder is one or two names down, so that no other path reaches a --delete sync; a worktree,
# whose .git is a file, may be deeper.
parts=("${(@s:/:)repo}")
if (( ${parts[(I)]} || ${parts[(I).]} || ${parts[(I)..]} )); then
  print -u2 "remote.sh: <repo> must be a folder name in $root, one level down (product/repo), or a worktree's path there, got: $repo"
  exit 2
fi
if [[ ! -d $root/$repo ]]; then
  print -u2 "remote.sh: no such folder: $root/$repo"
  exit 2
fi
# For a worktree: the folder of its repo, under $root, and its own git folder in that repo's
# .git, as paths from $root.
main= gitdir= in_git=1
if [[ -f $root/$repo/.git ]]; then
  local_common=$(git -C "$root/$repo" rev-parse --path-format=absolute --git-common-dir 2>/dev/null || true)
  local_gitdir=$(git -C "$root/$repo" rev-parse --absolute-git-dir 2>/dev/null || true)
  # :A of an empty name is the current folder, so an empty one stays empty.
  local_common=${local_common:+${local_common:A}} local_gitdir=${local_gitdir:+${local_gitdir:A}}
  if [[ -z $local_common || -z $local_gitdir || $local_common:t != .git || $local_common != $root/* \
        || $local_gitdir != $local_common/* || ! -d $local_common:h/.git ]]; then
    print -u2 "remote.sh: $root/$repo is a worktree whose repo isn't a git repo in $root, which the remote needs too"
    exit 2
  fi
  main=${${local_common:h}#$root/}
  gitdir=${local_gitdir#$root/}
elif (( $#parts > 2 )); then
  print -u2 "remote.sh: <repo> must be a folder name in $root, one level down (product/repo), or a worktree's path there, got: $repo"
  exit 2
elif [[ ! -e $root/$repo/.git ]]; then
  in_git=0
fi
problem=$(folder_problem "$root/$repo" "$root" $in_git)
if [[ -n $problem ]]; then
  print -ru2 "remote.sh: ${problem%%$'\n'*}"
  exit 2
fi

# A check's logs at any depth, so that a sync of a repo leaves those of a worktree inside it.
# Without times to go by, rsync compares contents. What Xcode makes on the way to a program is in
# <target>.build and XCBuildData of the build folder's own build folder. "H" hides these from the
# copy but, unlike an exclude, lets --delete take them on the remote. Only these names, as a
# folder build/build of another tool can hold a finished program.
sync() {
  rsync -a --no-times --checksum --delete \
    --filter 'H build*/build/*.build/' --filter 'H build*/build/XCBuildData/' \
    --exclude .venv --exclude node_modules --exclude __pycache__ --exclude /logs/ \
    --exclude tests/live/logs/ \
    "$root/$1/" "$host:$remote_root/$1/"
}

# One run at a time, as a second one's sync would replace files under the first one's command.
# lockf on the remote holds two files of lock_folder (from the remote's home), and the kernel
# frees a file when the lockf holding it ends, however it ends, so no run leaves a lock behind.
# run.lock is held from before the first sync until this script ends, by an ssh session that
# ends when its stdin, to_lock, closes. The command goes on when this script or its ssh is
# stopped, so it holds command.lock itself. The files "run" and "command" name the run that holds
# each, or held it last. A command starts only while "run" still names its own run: its script can
# have been killed while its ssh connected, and another run have begun. That run writes "run"
# before it looks at command.lock, and a command takes command.lock before it reads "run", so
# one of the two sees the other and gives way.
# With --wait the session blocks on each lock in place of giving up: lockf -k gives a lock to its
# waiters in the order they asked. A waiter whose remote.sh was stopped, or whose Mac is out of
# reach, still gets its turn there, so the holder of run.lock keeps it only if this script answers
# "held" with a line within answer_within seconds, and says "kept" then. Without that word this
# script copies nothing, as one on a Mac that slept through its turn mustn't.
answer_within=30
lock_folder='Library/Application Support/ableton-live-test-harness'
run_name="$repo: ${(j: :)${(q+)@}} (process $$ on ${(%):-%m}, since $(date '+%Y-%m-%d %H:%M:%S %Z'))"
# rsync makes the repo's folder but not its parent.
hold="print -r -- ${(q)run_name} > run
lockf -k -s -t 0 command.lock true || {
  print busy-command; cat command
  { holder=\$(/usr/sbin/lsof -t command.lock) && ps -o pgid= -p \${holder%%[^0-9]*} } || print unknown
  (( $wait )) || exit 0
  lockf -k -s command.lock true || exit
}
$(functions is_repo folder_problem outside_git_problem)
zmodload zsh/datetime
cd || exit
for folder in ${(q)harness}:1 ${(q)repo}:$in_git; do
  problem=\$(folder_problem \"\$HOME\"/${(q)remote_root}/\${folder%:*} \"\$HOME\"/${(q)remote_root} \${folder##*:})
  if [[ -n \$problem ]]; then print refused; print -r -- \"\$problem\"; exit 0; fi
done
mkdir -p ${(q)remote_root} ${(q)${:-$remote_root/$repo:h}} ${main:+${(q)${:-$remote_root/$main}}} && print -r -- held \$(( EPOCHREALTIME * 1000 )) && read -r -t $answer_within && print kept && cat > /dev/null"
queue= ssh_options=()
if (( wait )); then
  queue=" && lockf -k -s run.lock /bin/zsh -f -c ${(q)hold}"
  # A wait can be long, and one whose connection is gone has to say so.
  ssh_options=(-o ServerAliveInterval=30 -o ServerAliveCountMax=4)
fi
coproc ssh $ssh_options "$host" "mkdir -p ${(q)lock_folder} && cd ${(q)lock_folder} && lockf -k -s -t 0 run.lock /bin/zsh -f -c ${(q)hold} || { [ \$? = 75 ] && echo busy && cat run$queue; }"
lock_ssh=$!
exec {to_lock}>&p
answer= holder= group=

how_to_end() {
  print -r -- "that run's remote.sh is gone; if its command will never end, end it with: ssh $host kill -TERM -- -$group"
}

# How often a waiting run says that it still waits, in seconds.
note_every=300
say_waiting() { print -ru2 "remote.sh: $(date '+%Y-%m-%d %H:%M:%S') $1" }

# Reads the session's next line into answer, saying every note_every seconds what is waited for.
# Fails once the session has ended. read fails alike at a timeout and at the session's end.
read_waiting() {
  local noted=$SECONDS now
  while ! read -r -t $note_every -p answer; do
    kill -0 $lock_ssh 2>/dev/null || return 1
    if (( SECONDS - noted < note_every )); then sleep 0.1; continue; fi
    noted=$SECONDS
    # The run in the way may be another by now. A stopped run's command has no run any more.
    if [[ -z $group ]]; then
      now=$(ssh "$host" "cat ${(q)lock_folder}/run") && holder=$now
    fi
    say_waiting "still waiting after $(( (SECONDS - wait_start) / 60 )) min for $host: $holder"
  done
}

if (( wait )); then
  wait_start=$SECONDS waited=0
  read_waiting || true
  while [[ $answer == busy* ]]; do
    waited=1
    kind=$answer
    read -r -p holder || true
    say_waiting "waiting for another run on $host to end: $holder"
    if [[ $kind == busy-command ]]; then
      read -r -p group || true
      [[ $group != <2-> ]] || print -ru2 "remote.sh: $(how_to_end)"
    fi
    answer=
    read_waiting || true
  done
  if (( waited )) && [[ $answer == held\ * ]]; then
    say_waiting "it has ended; copying and running now, after $(( (SECONDS - wait_start) / 60 )) min"
  fi
else
  read -r -p answer || true
fi
if [[ $answer == busy* ]]; then
  read -r -p holder || true
  print -ru2 "remote.sh: another run has $host: $holder"
  print -u2 "remote.sh: nothing was copied or run; try again once that run's command has ended, or run it with --wait"
  # sshd gives each session a process group of its own, so the group is that command, what it
  # started, and the lockf that holds the lock for it.
  if [[ $answer == busy-command ]] && read -r -p group && [[ $group == <2-> ]]; then
    print -ru2 "remote.sh: $(how_to_end)"
  fi
  exit 75
elif [[ $answer == refused ]]; then
  read -r -p problem || true
  print -ru2 "remote.sh: on $host, $problem"
  exit 2
elif [[ $answer != held\ * ]]; then
  # The session ended without the lock, having said why on stderr.
  wait $lock_ssh
  exit 1
fi
# Waits for the session to end, so that a run right after this one finds the lock free.
release_lock() {
  exec {to_lock}>&-
  coproc :
  wait $lock_ssh || true
}
trap release_lock EXIT
# In a subshell, as writing to a session that has ended is a SIGPIPE.
(print -u $to_lock keep) 2>/dev/null || true
kept=
read -r -p kept || true
if [[ $kept != kept ]]; then
  print -u2 "remote.sh: this run didn't take its turn on $host within $answer_within s, and lost it; nothing was copied or run"
  exit 75
fi
# The remote's clock before the first sync, in ms: what a sync writes there is newer.
copy_start=${answer#held }

sync $harness
# Before the worktree, so that a run stopped here leaves no worktree in a folder that isn't a repo.
[[ -z $main ]] || sync $main/.git
[[ $repo == $harness ]] || sync $repo
if [[ -n $main ]]; then
  # The repo's .git, which holds the worktree's commits, index and HEAD. The worktree's .git
  # names its git folder by this Mac's path, which the remote doesn't have, so it is pointed at
  # the remote's copy, after every sync, as the sync puts this Mac's back.
  ssh "$host" "printf 'gitdir: %s\\n' \"\$HOME\"/${(q)remote_root}/${(q)gitdir} > ${(q)remote_root}/${(q)repo}/.git"
fi

# Tools such as Node can be installed under ~/.local or Homebrew on the remote; a
# non-interactive ssh shell doesn't have them on PATH. Expanded by the remote's shell.
remote_path='export PATH=$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH'

# Only a copied build has times to put in order with its sources'.
builds=("$root/$repo"/build(|-*)(N/))
if (( $#builds )); then
  node "$clone/harness/copied-times.js" list "$root/$repo" \
    | ssh "$host" "$remote_path; cd ~/${(q)remote_root} && node ${(q)harness}/harness/copied-times.js order ${(q)repo} $copy_start"
fi

# Checks find the harness through LIVE_HARNESS, falling back to a fixed path.
remote_env="$remote_path; export LIVE_HARNESS=\$HOME/${(q)remote_root}/${(q)harness}/harness"

# The words of the command, each quoted so it reaches the remote's shell intact. The exit keeps
# that shell until the command ends, as lockf gives 70 for a command that a signal ended, and the
# shell 128 and the signal's number. That shell reads ~/.zshenv itself, for the functions and
# aliases set there, so remote_env comes after it, as that file can set PATH too.
remote_command="$remote_env
[[ \"\$(<~/${(q)lock_folder}/run)\" == ${(q)run_name} ]] || { print -u2 'remote.sh: another run has begun since; the command was not run'; exit 75; }
print -r -- ${(q)run_name} > ~/${(q)lock_folder}/command
cd ~/${(q)remote_root}/${(q)repo} || exit
${(j: :)${(q)@}}; exit \$?"
run_status=0
ssh "$host" "lockf -k -t 0 ~/${(q)lock_folder}/command.lock /bin/zsh -c ${(q)remote_command}" || run_status=$?

# Move the run's logs here, after a failed run too, if the remote has any. Logs that can't be
# moved stay on the remote, where the sync leaves them alone, and come back after the next run.
bring_back_logs() {
  local folder=tests/live/logs
  ssh "$host" test -d "${(q)remote_root}/${(q)repo}/$folder" || return 0
  { mkdir -p "$root/$repo/$folder" && rsync -a --remove-source-files "$host:$remote_root/$repo/$folder/" "$root/$repo/$folder/" } \
    || print -u2 "remote.sh: could not bring the run's logs back from $host; the next run will retry"
}

# Move the remote's captures to this Mac's captures folder (harness/captures.js), naming each
# on stderr: only finished ones, not a video still being recorded, and none whose name is
# already here, so nothing here is overwritten. What stays comes back after a later run, or
# is deleted there once a capture is saved there more than 7 days after it.
bring_back_captures() {
  local listed
  listed=$(ssh "$host" "$remote_path; cd ~/${(q)remote_root}/${(q)harness} && node harness/captures.js finished") || {
    print -u2 "remote.sh: could not list the remote's captures; a later run will bring them back"
    return 0
  }
  local -a lines=("${(@f)listed}")
  local there=$lines[1]
  local -a names=("${(@)lines[2,-1]}")
  (( $#names )) || return 0
  # This Mac's captures folder, as captures.js finds it. os.tmpdir() is TMPDIR without its last
  # slash, or /tmp.
  local here=${${TMPDIR:-/tmp}%/}/ableton-harness-captures
  # A name already here is left on the remote and said so. openrsync deletes the source of a
  # file --ignore-existing skips, so such a name is never handed to rsync.
  local name
  local -a send
  for name in $names; do
    if [[ -e $here/$name ]]; then
      print -u2 "remote.sh: $there/$name on $host is also here; left there"
    else
      send+=($name)
    fi
  done
  (( $#send )) || return 0
  local list moved rsync_status=0
  list=$(mktemp -t remote-captures) || return 0
  print -rl -- $send > $list
  # Each file rsync names it has copied is named here, also when it then fails on another,
  # because a failed openrsync left what it had copied on the remote too, where a later run
  # finds the name already here.
  if mkdir -p "$here"; then
    moved=$(rsync -a --ignore-existing --remove-source-files --files-from="$list" --out-format="%n" \
      "$host:$there/" "$here/") || rsync_status=$?
  else
    rsync_status=1
  fi
  for name in ${(f)moved}; do
    (( ${send[(Ie)$name]} )) && print -u2 "remote.sh: brought back $here/$name"
  done
  (( rsync_status == 0 )) \
    || print -u2 "remote.sh: could not bring the remote's captures back from $host, or not all of them; the next run will retry those not here"
  rm -f $list
}

bring_back_logs
bring_back_captures
exit $run_status
