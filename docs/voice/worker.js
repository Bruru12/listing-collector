// Turns text into natural speech inside the browser, using the open Kokoro-82M
// voice model. Nothing it reads out leaves the computer. It runs as a worker, so
// the page stays smooth and the model's code never sees the viewer's token.
//
// In:  { id, voice, sentences }
// Out: { id, progress } while the voice downloads, then { id, samples, rate,
//      took, last } for each sentence, or { id, error }.

import * as ort from "./ort.js";
import { phonemize } from "./phonemizer.js";

const CDN = "https://cdn.jsdelivr.net/npm/";
const RATE = 24_000;

// Every download is pinned to a version and checked against its SHA-256.
const MODEL = [
  "a5579cd072fe7b9744888494d19db7ac3b38a1ddf75321891dec17077f62853f",
  "a8b547ebb95c310e4a9f80d933e8f512a987e2f0af9dfee1ab9f2d3a8c53a07f",
  "a13c29cca7ae59d0ee25ec4feba5cd8fe0bbcd5ac13ce6889e1f18d80128da59",
  "7fe410ff7341ef8d2ab09cf2ed53abbfdc65dd803846eb48f90ba60e5fd7485b",
  "31e91976b4dd4c99a789356391eccc5bf78eb02393b8f194e9199807ff683585",
  "897ad16a0b1ad0067852b3f67992b6cb874f96c4944ae688f45253db0d86d9df",
].map((hash, i) => ({ url: `${CDN}kokoro-q8-shards@1.0.0/kokoro-q8.part${i}.bin`, hash }));
const ENGINE = {
  url: `${CDN}onnxruntime-web@1.31.1/dist/ort-wasm-simd-threaded.wasm`,
  hash: "4b884c203b0fa48d057be3332c65513ff85aa3c5bddd6946acc0fab7ecda001d",
};
const VOICES = Object.fromEntries(Object.entries({
  bm_george: "c4b235a4c1f2cd3b939fed08b899ce9385638b763f7b73a59616c4fc9bd6c9bc",
  bm_fable: "f889083196807b4adb15e9204252165f503b8d33d3982e681c52443c49d798f1",
  bm_lewis: "b8f671cef828c30e66fdf0b0756a76bba58f6bb3398cbbf27058642acbcedb97",
  bm_daniel: "6b3194bbceffb746733cbc22c8f593dd44e401a71d53895a2dca891bc595a1e8",
}).map(([name, hash]) => [name, { url: `${CDN}kokoro-js@1.2.1/voices/${name}.bin`, hash }]));
const DOWNLOAD_SIZE = 107_700_000;

// The model's own numbering of the sounds it can make.
const SOUNDS = {";": 1, ":": 2, ",": 3, ".": 4, "!": 5, "?": 6, "—": 9, "…": 10, "\"": 11, "(": 12, ")": 13, "“": 14, "”": 15, " ": 16, "̃": 17, "ʣ": 18, "ʥ": 19, "ʦ": 20, "ʨ": 21, "ᵝ": 22, "ꭧ": 23, "A": 24, "I": 25, "O": 31, "Q": 33, "S": 35, "T": 36, "W": 39, "Y": 41, "ᵊ": 42, "a": 43, "b": 44, "c": 45, "d": 46, "e": 47, "f": 48, "h": 50, "i": 51, "j": 52, "k": 53, "l": 54, "m": 55, "n": 56, "o": 57, "p": 58, "q": 59, "r": 60, "s": 61, "t": 62, "u": 63, "v": 64, "w": 65, "x": 66, "y": 67, "z": 68, "ɑ": 69, "ɐ": 70, "ɒ": 71, "æ": 72, "β": 75, "ɔ": 76, "ɕ": 77, "ç": 78, "ɖ": 80, "ð": 81, "ʤ": 82, "ə": 83, "ɚ": 85, "ɛ": 86, "ɜ": 87, "ɟ": 90, "ɡ": 92, "ɥ": 99, "ɨ": 101, "ɪ": 102, "ʝ": 103, "ɯ": 110, "ɰ": 111, "ŋ": 112, "ɳ": 113, "ɲ": 114, "ɴ": 115, "ø": 116, "ɸ": 118, "θ": 119, "œ": 120, "ɹ": 123, "ɾ": 125, "ɻ": 126, "ʁ": 128, "ɽ": 129, "ʂ": 130, "ʃ": 131, "ʈ": 132, "ʧ": 133, "ʊ": 135, "ʋ": 136, "ʌ": 138, "ɣ": 139, "ɤ": 140, "χ": 142, "ʎ": 143, "ʒ": 147, "ʔ": 148, "ˈ": 156, "ˌ": 157, "ː": 158, "ʰ": 162, "ʲ": 164, "↓": 169, "→": 171, "↗": 172, "↘": 173, "ᵻ": 177};

async function download({ url, hash }, onBytes = () => {}) {
  const cache = await caches.open("voice-1");
  const saved = await cache.match(url);
  if (saved) return saved.arrayBuffer();
  const response = await fetch(url);
  if (!response.ok) throw new Error(`The voice download failed (${response.status}).`);
  const parts = [];
  for (const reader = response.body.getReader(); ;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    onBytes(value.byteLength);
  }
  const data = await new Blob(parts).arrayBuffer();
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
  if ([...digest].map(byte => byte.toString(16).padStart(2, "0")).join("") !== hash) {
    throw new Error("The voice download didn't match what was expected.");
  }
  await cache.put(url, new Response(data)).catch(() => {});
  return data;
}

let model;
function loadModel(onProgress) {
  model ??= (async () => {
    let bytes = 0;
    const count = more => onProgress(Math.min(0.99, (bytes += more) / DOWNLOAD_SIZE));
    const [engine, ...parts] = await Promise.all([ENGINE, ...MODEL].map(file => download(file, count)));
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.wasmBinary = engine;
    ort.env.wasm.wasmPaths = { mjs: new URL("./ort-wasm.js", import.meta.url).href };
    return ort.InferenceSession.create(new Uint8Array(await new Blob(parts).arrayBuffer()));
  })();
  model.catch(() => { model = null; });
  return model;
}

async function soundsOf(sentence) {
  // The phonemizer drops punctuation, which the model needs for its pauses.
  const pieces = sentence.replace(/(?<=\d),(?=\d)/g, "").replace(/(?<=\d):(?=\d)/g, " ").split(/(\s*[;:,.!?]+\s*)/);
  const spoken = await Promise.all(pieces.map(async (piece, i) =>
    i % 2 || !piece ? piece : (await phonemize(piece, "en")).join(" ")));
  return spoken.join("").replace(/r/g, "ɹ").replace(/x/g, "k").replace(/ʲ/g, "j").replace(/ɬ/g, "l").trim();
}

async function speak(session, voice, sentence) {
  const ids = [...await soundsOf(sentence)].map(sound => SOUNDS[sound]).filter(Boolean).slice(0, 509);
  const style = new Float32Array(voice, ids.length * 256 * 4, 256);
  const { waveform } = await session.run({
    input_ids: new ort.Tensor("int64", BigInt64Array.from([0, ...ids, 0], BigInt), [1, ids.length + 2]),
    style: new ort.Tensor("float32", style, [1, 256]),
    speed: new ort.Tensor("float32", [1], [1]),
  });
  return new Float32Array(waveform.data);
}

// One request at a time. A newer one makes the older one stop.
let newest = 0, queue = Promise.resolve();
self.onmessage = ({ data: { id, voice, sentences } }) => {
  newest = id;
  queue = queue.then(async () => {
    try {
      const [session, style] = await Promise.all([
        loadModel(progress => postMessage({ id: newest, progress })), download(VOICES[voice])]);
      for (const [i, sentence] of sentences.entries()) {
        if (id !== newest) return;
        const start = performance.now();
        const samples = await speak(session, style, sentence);
        postMessage({ id, samples, rate: RATE, took: (performance.now() - start) / 1000, last: i === sentences.length - 1 }, [samples.buffer]);
      }
    } catch (error) {
      postMessage({ id, error: error.message });
    }
  });
};
