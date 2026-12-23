// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDWave Player Exception.
// A blind listening test as one HTML file: for each excerpt the listener hears A (original), B (replica) and X (one of
// the two, drawn at random) and says which one X is. Somebody who cannot tell them apart is right half of the time.

export interface AbxExcerpt { label: string; original: Int16Array; replica: Int16Array }

export function wavBytes(samples: Int16Array, rate: number): Buffer {
  const wav = Buffer.alloc(44 + samples.length * 2);
  wav.write("RIFF", 0); wav.writeUInt32LE(wav.length - 8, 4); wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate * 2, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write("data", 36); wav.writeUInt32LE(samples.length * 2, 40);
  samples.forEach((v, i) => wav.writeInt16LE(v, 44 + 2 * i));
  return wav;
}

/** Probability of at least `right` correct answers in `trials` by guessing. */
export function guessingProbability(right: number, trials: number): number {
  let term = 0.5 ** trials, sum = 0;
  for (let k = 0; k <= trials; k += 1) {
    if (k >= right) sum += term;
    term = (term * (trials - k)) / (k + 1);
  }
  return Math.min(1, sum);
}

export function abxPage(excerpts: AbxExcerpt[], rate: number, trials = 16): string {
  const data = excerpts.map(({ label, original, replica }) => ({ label, a: wavBytes(original, rate).toString("base64"), b: wavBytes(replica, rate).toString("base64") }));
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Listening test</title>
<style>
:root{color-scheme:light dark}body{font:17px/1.5 system-ui,sans-serif;max-width:40rem;margin:2rem auto;padding:0 1rem}
button{font:inherit;padding:.6rem 1.2rem;margin:.2rem;min-width:4.5rem}button.on{outline:3px solid Highlight}progress{width:100%}td{padding-right:1.5rem}
</style></head><body>
<h1>Listening test</h1>
<p>Play A, B and X as often as you like; they stay in step, so you can switch while they play. X is either A or B. Say which. Guess when you are not sure. Use headphones.</p>
<progress id="p" max="${trials}" value="0"></progress><p id="where"></p>
<p><button id="a">A</button><button id="b">B</button><button id="x">X</button><button id="stop">Stop</button></p>
<p><button id="isA">X is A</button><button id="isB">X is B</button></p>
<div id="end" hidden><h2>Result</h2><p id="verdict"></p><table id="t"></table><button id="save">Save result</button></div>
<script>
const DATA=${JSON.stringify(data)},TRIALS=${trials};
const el=(id)=>document.getElementById(id);let context,buffers=[],sources=[],gains=[],trial=0,truth,answers=[];
const order=Array.from({length:TRIALS},(_,i)=>i%DATA.length);
const coin=()=>crypto.getRandomValues(new Uint8Array(1))[0]&1;
async function load(){context=new AudioContext();for(const d of DATA){const get=async(s)=>context.decodeAudioData(Uint8Array.from(atob(s),c=>c.charCodeAt(0)).buffer);buffers.push([await get(d.a),await get(d.b)])}}
function stop(){sources.forEach(s=>{try{s.stop()}catch{}});sources=[];["a","b","x"].forEach(k=>el(k).classList.remove("on"))}
async function play(k){if(!context)await load();if(!sources.length){const pair=buffers[order[trial]];gains=[];sources=pair.map(b=>{const s=context.createBufferSource(),g=context.createGain();s.buffer=b;s.loop=true;g.gain.value=0;s.connect(g).connect(context.destination);gains.push(g);return s});const at=context.currentTime+.05;sources.forEach(s=>s.start(at))}
const which=k==="a"?0:k==="b"?1:truth;gains.forEach((g,i)=>g.gain.setTargetAtTime(i===which?1:0,context.currentTime,.004));["a","b","x"].forEach(n=>el(n).classList.toggle("on",n===k))}
function next(){stop();if(trial>=TRIALS)return finish();truth=coin();el("p").value=trial;el("where").textContent="Question "+(trial+1)+" of "+TRIALS}
function answer(n){answers.push({excerpt:DATA[order[trial]].label,right:n===truth});trial+=1;next()}
function chance(r,n){let t=.5**n,s=0;for(let k=0;k<=n;k++){if(k>=r)s+=t;t=t*(n-k)/(k+1)}return Math.min(1,s)}
let result;function finish(){el("p").value=TRIALS;["a","b","x","stop","isA","isB"].forEach(k=>el(k).disabled=true);const right=answers.filter(a=>a.right).length,p=chance(right,TRIALS);result={trials:TRIALS,right,probabilityByGuessing:p,answers};
el("verdict").textContent=right+" of "+TRIALS+" right. "+(p<.05?"This listener hears a difference (a guesser does this well "+(100*p).toFixed(1)+" % of the time).":"No evidence of a difference: a guesser does this well "+(100*p).toFixed(0)+" % of the time.");
const by={};for(const a of answers){by[a.excerpt]??=[0,0];by[a.excerpt][0]+=a.right;by[a.excerpt][1]++}el("t").innerHTML="";for(const [k,[r,n]] of Object.entries(by)){const row=el("t").insertRow();row.insertCell().textContent=k;row.insertCell().textContent=r+" of "+n}el("end").hidden=false}
el("save").onclick=()=>{const a=document.createElement("a");a.href=URL.createObjectURL(new Blob([JSON.stringify(result)],{type:"application/json"}));a.download="listening-result.json";a.click()};
for(const k of ["a","b","x"])el(k).onclick=()=>play(k);el("stop").onclick=stop;el("isA").onclick=()=>answer(0);el("isB").onclick=()=>answer(1);next();
</script></body></html>
`;
}
