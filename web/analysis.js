// Reference-energy scheduling, the browser counterpart of the plugin's
// AnalysisThread (plugin/Source/PluginProcessor.cpp):
//   - when the analysis-relevant inputs differ from the last analysed set, they
//     become pending and 0 is published at once (the engine then uses its
//     classical estimate until the result lands);
//   - once the pending inputs have held still for debounceMs, analyse() runs;
//   - the first analysis is not debounced and publishes no 0 before it;
//   - the published eRef is 0 unless the result is valid, finite and positive
//     (qs_analyse already returns it that way).
// A result whose inputs changed while it ran is not published; the next pass
// publishes 0 and schedules the new inputs instead. When the inputs go back to the
// last analysed set while a 0 is published, that set's result is published again.
//
// analyse() itself runs in a Web Worker (analysis-worker.js), never on the audio
// thread. Clock and timers are injected so the logic is testable under Node.

import { sameAnalysisInputs } from './params.js';

const eRefOf = (r) => (r && r.eRef > 0 && Number.isFinite(r.eRef) ? r.eRef : 0);

export class AnalysisScheduler {
  constructor({ runAnalysis, publish, now = () => performance.now(), setTimer = setTimeout, clearTimer = clearTimeout, debounceMs = 150 }) {
    this.runAnalysis = runAnalysis;  // async (params) => { eRef, ... }
    this.publish = publish;          // (eRef, result | null) => void
    this.now = now;
    // Wrapped: browsers throw "Illegal invocation" if setTimeout is called as a
    // method of another object (this.setTimer(...)).
    this.setTimer = (fn, ms) => setTimer(fn, ms);
    this.clearTimer = (id) => clearTimer(id);
    this.debounceMs = debounceMs;
    this.latest = null;
    this.analysed = null;
    this.pending = null;
    this.pendingSince = 0;
    this.busy = false;
    this.timer = null;
    this.analysedResult = null;      // the result for `analysed`, published or not
  }

  get isPending() { return this.busy || this.pending !== null; }

  update(params) {
    this.latest = { ...params };
    this.check();
  }

  check() {
    if (this.busy || !this.latest) return;  // re-checked when the running analysis lands
    const first = this.analysed === null;
    if (!first && sameAnalysisInputs(this.latest, this.analysed)) {
      const republish = this.pending !== null;  // a 0 was published since
      this.pending = null;
      this.cancelTimer();
      if (republish) this.publish(eRefOf(this.analysedResult), this.analysedResult);
      return;
    }
    if (!this.pending || !sameAnalysisInputs(this.latest, this.pending)) {
      this.pending = { ...this.latest };
      this.pendingSince = this.now();
      if (!first) this.publish(0, null);
    }
    const waited = this.now() - this.pendingSince;
    if (first || waited >= this.debounceMs) {
      this.cancelTimer();
      this.run(this.pending);
    } else if (this.timer === null) {
      this.timer = this.setTimer(() => { this.timer = null; this.check(); }, this.debounceMs - waited);
    }
  }

  cancelTimer() {
    if (this.timer !== null) {
      this.clearTimer(this.timer);
      this.timer = null;
    }
  }

  async run(p) {
    this.busy = true;
    let result = null;
    try {
      result = await this.runAnalysis(p);
    } catch (err) {
      result = { eRef: 0, error: String(err) };
    }
    this.busy = false;
    this.analysed = p;
    this.analysedResult = result;
    this.pending = null;
    if (sameAnalysisInputs(this.latest, p)) this.publish(eRefOf(result), result);
    this.check();
  }
}
