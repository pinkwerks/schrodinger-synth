// Canvas2D view of one snapshot, drawn as the plugin's WavefunctionView
// (plugin/Source/PluginEditor.cpp): V filled grey and clipped to vDisplayMax, the
// probe marker (two ears in Position output, each with its listening window, and the
// packet's mean position when the probe follows it) or the scanned band, Re and Im as
// thin lines about a baseline, |psi|^2 as a thick line rising from it, and the grid ends
// as axis labels. With no note sounding, a preview snapshot shows the landscape and the
// packet the next note starts from, drawn faint. With the drive on, the floor it tilts:
// a band over the range of the tilt and, while it is slow enough to follow, the tilted V.
import { SNAP, SNAP_HEADER } from './qs-api.js';

// Christmas palette: pine potential, holly-red Re, ribbon-gold Im, snow-white |psi|^2
const C = {
  plotBg: 'rgba(6, 18, 12, 0.35)',   // see-through: the background road shows behind the plot
  potential: 'rgba(76, 140, 92, 0.38)',
  re: 'rgba(239, 91, 103, 0.92)',
  im: 'rgba(242, 195, 91, 0.92)',
  prob: '#ffffff',
  probe: '#f2c35b',
  band: 'rgba(242, 195, 91, 0.10)',
  bandEdge: 'rgba(242, 195, 91, 0.45)',
  baseline: 'rgba(255, 255, 255, 0.12)',
  axis: '#a7b8a4',
  driveBand: 'rgba(170, 200, 255, 0.16)',
  drive: 'rgba(190, 215, 255, 0.85)',
};

// The tilted floor is drawn while the drive's phase moves less than this (radians) from one
// snapshot to the next, so it visibly rocks (Scan, where simulated time runs slowly). In
// Probe the drive runs at the note's own frequencies and would only flicker: the band
// alone shows it there.
const DRIVE_FOLLOW = 0.6;

const PREVIEW_ALPHA = 0.45;  // as the plugin's WavefunctionView

export class PlotView {
  constructor(canvas) {
    this.canvas = canvas;
    this.g = canvas.getContext('2d');
    this.ampScale = 0;
    this.probScale = 0;
    this.snap = null;
    this.fade = true;   // fade the wavefunction's curves with the envelope (snapshot SNAP.env)
    this.driveT = null;      // simulated time of the last snapshot with the drive on
    this.driveSlow = false;  // the drive's phase moved less than DRIVE_FOLLOW since then
  }

  // Peak-hold with a slow decay keeps the scale steady while the packet breathes.
  setSnapshot(snap) {
    this.snap = snap;
    if (snap[SNAP.driveAmp] > 0) {
      const t = snap[SNAP.time];
      this.driveSlow = this.driveT !== null && snap[SNAP.driveGap] * Math.abs(t - this.driveT) < DRIVE_FOLLOW;
      this.driveT = t;
    } else {
      this.driveT = null;
      this.driveSlow = false;
    }
    const n = snap[SNAP.n] | 0;
    const re = snap.subarray(SNAP_HEADER, SNAP_HEADER + n);
    const im = snap.subarray(SNAP_HEADER + n, SNAP_HEADER + 2 * n);
    const pr = snap.subarray(SNAP_HEADER + 2 * n, SNAP_HEADER + 3 * n);
    // non-finite samples are skipped (NaN fails every comparison), so one bad
    // snapshot cannot latch a NaN scale
    let peakAmp = 0, peakProb = 0;
    for (let i = 0; i < n; ++i) {
      const a = Math.abs(re[i]), b = Math.abs(im[i]);
      if (a > peakAmp && a < Infinity) peakAmp = a;
      if (b > peakAmp && b < Infinity) peakAmp = b;
      if (pr[i] > peakProb && pr[i] < Infinity) peakProb = pr[i];
    }
    if (!Number.isFinite(this.ampScale)) this.ampScale = 0;
    if (!Number.isFinite(this.probScale)) this.probScale = 0;
    this.ampScale = Math.max(peakAmp, this.ampScale * 0.985);
    this.probScale = Math.max(peakProb, this.probScale * 0.985);
  }

  resize() {
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(1, Math.round(this.canvas.clientWidth * dpr));
    const h = Math.max(1, Math.round(this.canvas.clientHeight * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    return dpr;
  }

  // p: the params (mapping, output, probeFollow pick what the read-out marks show)
  draw(p) {
    const mapping = p.mapping;
    const dpr = this.resize();
    const g = this.g;
    const W = this.canvas.width, H = this.canvas.height;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, W, H);
    g.fillStyle = C.plotBg;
    g.fillRect(0, 0, W, H);
    g.scale(dpr, dpr);
    const w = W / dpr, h = H / dpr;

    const s = this.snap;
    const n = s ? s[SNAP.n] | 0 : 0;
    if (!s || n < 2 || !(s[SNAP.xMax] > s[SNAP.xMin])) {
      g.fillStyle = '#a7b8a4';
      g.font = '15px system-ui, sans-serif';
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText('Play a note', w / 2, h / 2 - 10);
      g.font = '13px system-ui, sans-serif';
      g.fillText('or press Space to hear a carol, and play along', w / 2, h / 2 + 11);
      return;
    }

    const pad = 4;
    const left = pad, right = w - pad, top = pad, bottom = h - pad, ph = bottom - top;
    const xMin = s[SNAP.xMin], xMax = s[SNAP.xMax];
    const xToPx = (x) => left + ((x - xMin) / (xMax - xMin)) * (right - left);
    const iToPx = (i) => left + (i / (n - 1)) * (right - left);
    const re = s.subarray(SNAP_HEADER, SNAP_HEADER + n);
    const im = s.subarray(SNAP_HEADER + n, SNAP_HEADER + 2 * n);
    const pr = s.subarray(SNAP_HEADER + 2 * n, SNAP_HEADER + 3 * n);
    const v = s.subarray(SNAP_HEADER + 3 * n, SNAP_HEADER + 4 * n);

    // V(x), clipped to vDisplayMax, filled up from the bottom
    const vMax = s[SNAP.vDisplayMax] > 0 ? s[SNAP.vDisplayMax] : 1;
    g.beginPath();
    g.moveTo(left, bottom);
    for (let i = 0; i < n; ++i) g.lineTo(iToPx(i), bottom - Math.min(1, Math.max(0, v[i] / vMax)) * ph);
    g.lineTo(right, bottom);
    g.closePath();
    g.fillStyle = C.potential;
    g.fill();

    // the drive: the state feels V(x) + D x, D swinging between -A and A
    const A = s[SNAP.driveAmp];
    if (A > 0) {
      const xAt = (i) => xMin + (i / (n - 1)) * (xMax - xMin);
      const yAt = (val) => bottom - Math.min(1, Math.max(0, val / vMax)) * ph;
      g.beginPath();
      for (let i = 0; i < n; ++i) { const y = yAt(v[i] + A * xAt(i)); if (i === 0) g.moveTo(iToPx(i), y); else g.lineTo(iToPx(i), y); }
      for (let i = n - 1; i >= 0; --i) g.lineTo(iToPx(i), yAt(v[i] - A * xAt(i)));
      g.closePath();
      g.fillStyle = C.driveBand;
      g.fill();
      if (this.driveSlow) {
        const D = s[SNAP.driveField];
        g.beginPath();
        for (let i = 0; i < n; ++i) { const y = yAt(v[i] + D * xAt(i)); if (i === 0) g.moveTo(iToPx(i), y); else g.lineTo(iToPx(i), y); }
        g.strokeStyle = C.drive;
        g.lineWidth = 1.5;
        g.stroke();
      }
    }

    g.save();
    g.beginPath();
    g.rect(left, top, right - left, ph);
    g.clip();

    // readout region: the probe point, or the scanned band
    if (mapping === 0) {
      const dx = (xMax - xMin) / Math.max(1, n - 1);
      const ears = s[SNAP.probeX2] !== s[SNAP.probeX] ? [s[SNAP.probeX], s[SNAP.probeX2]] : [s[SNAP.probeX]];
      for (const ear of ears) {
        if (s[SNAP.probeWidth] > 0) {  // the window's support: a triangle of half-width dx + width / 2
          const half = dx + 0.5 * s[SNAP.probeWidth];
          const x0 = xToPx(ear - half), x1 = xToPx(ear + half);
          g.fillStyle = C.band;
          g.fillRect(x0, top, Math.max(1, x1 - x0), ph);
        }
        const px = xToPx(ear);
        g.strokeStyle = C.probe;
        g.lineWidth = 1.5;
        g.beginPath(); g.moveTo(px, top); g.lineTo(px, bottom); g.stroke();
      }
      if (p.probeFollow && p.output !== 3) {  // the packet's mean position, which the probe follows
        const mx = xToPx(s[SNAP.meanX]);
        g.fillStyle = C.probe;
        g.beginPath(); g.moveTo(mx - 5, bottom); g.lineTo(mx + 5, bottom); g.lineTo(mx, bottom - 8); g.closePath(); g.fill();
      }
    } else {
      const x0 = xToPx(Math.min(s[SNAP.scanLo], s[SNAP.scanHi]));
      const x1 = xToPx(Math.max(s[SNAP.scanLo], s[SNAP.scanHi]));
      g.fillStyle = C.band;
      g.fillRect(x0, top, Math.max(1, x1 - x0), ph);
      g.strokeStyle = C.bandEdge;
      g.lineWidth = 1;
      g.beginPath(); g.moveTo(x0, top); g.lineTo(x0, bottom); g.moveTo(x1, top); g.lineTo(x1, bottom); g.stroke();
    }

    // psi: Re and Im oscillate about a baseline; |psi|^2 rises from it
    const y0 = top + 0.62 * ph;
    const ampH = 0.34 * ph, probH = 0.58 * ph;
    const amp = Math.max(this.ampScale, 1e-9);
    const prob = Math.max(this.probScale, 1e-12);
    g.strokeStyle = C.baseline;
    g.lineWidth = 1;
    g.beginPath(); g.moveTo(left, Math.round(y0) + 0.5); g.lineTo(right, Math.round(y0) + 0.5); g.stroke();

    const line = (arr, scale, height, color, width) => {
      g.beginPath();
      for (let i = 0; i < n; ++i) {
        const y = y0 - (arr[i] / scale) * height;
        if (i === 0) g.moveTo(iToPx(i), y); else g.lineTo(iToPx(i), y);
      }
      g.strokeStyle = color;
      g.lineWidth = width;
      g.lineJoin = 'round';
      g.lineCap = 'round';
      g.stroke();
    };
    // with Fade on, the curves follow the envelope: they fade through the release with
    // the sound (the wavefunction itself keeps its size: the envelope shapes only the output).
    // A preview has no envelope (it is 0 with no note): drawn at a fixed faint alpha.
    const env = this.snap ? this.snap[SNAP.env] : 1;
    g.globalAlpha = s[SNAP.preview] ? PREVIEW_ALPHA
      : this.fade ? Math.min(1, Math.max(0, Number.isFinite(env) ? env : 1)) : 1;
    line(re, amp, ampH, C.re, 1);
    line(im, amp, ampH, C.im, 1);
    line(pr, prob, probH, C.prob, 2.6);
    g.globalAlpha = 1;
    g.restore();

    // axis ends
    g.fillStyle = C.axis;
    g.font = '11px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
    g.textBaseline = 'bottom';
    g.textAlign = 'left';
    g.fillText(xMin.toFixed(1), left + 2, bottom - 1);
    g.textAlign = 'right';
    g.fillText(xMax.toFixed(1), right - 2, bottom - 1);
  }
}

export function readoutText(s) {
  if (!s) return 'no snapshot yet';
  return `t ${s[SNAP.time].toFixed(2)}   norm ${s[SNAP.norm].toFixed(6)}   E ${s[SNAP.energy].toFixed(4)}   ` +
    `substeps ${s[SNAP.substeps] | 0}   eRef ${s[SNAP.eRef].toFixed(4)}   ` +
    (s[SNAP.driveGap] > 0 ? `drive gap ${s[SNAP.driveGap].toFixed(4)}   ` : '') +
    (s[SNAP.active] ? '[sounding]' : s[SNAP.preview] ? '[preview]' : '[idle]');
}
