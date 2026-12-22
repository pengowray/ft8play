// Worker for timers.js: posts each id back after its delay.
onmessage = (e) => { setTimeout(() => postMessage(e.data.id), e.data.ms); };
