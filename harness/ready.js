"use strict";

// Waits for a program this process has started to say that it is ready, for video.js's recorder
// and the programs that a check starts.

// Resolves with the match once `child` has said `pattern` on its stdout, or on any of `streams`.
// Rejects with the last line of its stderr if it ends first, or can't run, and after `ms`, if
// given, with `late` as the message, having sent it SIGTERM. The streams stay open and
// flowing, for the caller to read on, and what else the child does is the caller's.
function whenSaid(child, pattern, { streams = [child.stdout], ms, late } = {}) {
  let [said, complained] = [new Map(streams.map((stream) => [stream, ""])), ""];
  let stop;
  return new Promise((resolve, reject) => {
    const hear = (data, stream) => {
      said.set(stream, said.get(stream) + data);
      const match = pattern.exec(said.get(stream));
      if (match) resolve(match);
    };
    const complain = (data) => { complained += data; };
    const ended = (code, signal) => reject(new Error(complained.trim().split("\n").pop() || `it ended with ${signal ?? `status ${code}`}`));
    const heard = streams.map((stream) => [stream, (data) => hear(data, stream)]);
    heard.forEach(([stream, listener]) => stream.on("data", listener));
    child.stderr?.on("data", complain);
    child.on("error", reject);
    child.on("close", ended);
    const timer = ms === undefined ? undefined : setTimeout(() => {
      child.kill("SIGTERM");
      reject(new Error(late ?? `it said nothing within ${ms} ms`));
    }, ms);
    stop = () => {
      clearTimeout(timer);
      heard.forEach(([stream, listener]) => stream.off("data", listener));
      child.stderr?.off("data", complain);
      child.off("close", ended);
    };
  }).finally(() => stop());
}

module.exports = { whenSaid };
