// Runs on the audio thread. Collects the captured audio in 4096-frame chunks
// and hands them to the content script without blocking.
class LoopcatcherCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.size = 4096;
    this.l = new Float32Array(this.size);
    this.r = new Float32Array(this.size);
    this.n = 0;
  }

  process(inputs) {
    const input = inputs[0];
    if (input && input.length) {
      const a = input[0];
      const b = input[1] || input[0];
      const len = a.length;
      let i = 0;
      while (i < len) {
        const take = Math.min(len - i, this.size - this.n);
        this.l.set(a.subarray(i, i + take), this.n);
        this.r.set(b.subarray(i, i + take), this.n);
        this.n += take;
        i += take;
        if (this.n === this.size) {
          this.port.postMessage({ l: this.l, r: this.r }, [this.l.buffer, this.r.buffer]);
          this.l = new Float32Array(this.size);
          this.r = new Float32Array(this.size);
          this.n = 0;
        }
      }
    }
    return true;
  }
}

registerProcessor('loopcatcher-capture', LoopcatcherCapture);
