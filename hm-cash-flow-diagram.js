/*!
 * hm-cash-flow-diagram v1.0.0
 * A vanilla JavaScript cash flow diagram control for financial engineering.
 * https://github.com/hyacinthmacawco/cash-flow-diagram
 * Docs & live examples: https://hyacinthmacawco.github.io/cash-flow-diagram
 * License: MIT
 */
(function (global, factory) {
  typeof exports === 'object' && typeof module !== 'undefined'
    ? (module.exports = factory())
    : typeof define === 'function' && define.amd
      ? define(factory)
      : ((global = typeof globalThis !== 'undefined' ? globalThis : global || self),
        (global.HMCashFlowDiagram = factory()));
})(this, function () {
  'use strict';

  var VERSION = '1.0.0';
  var SVG_NS = 'http://www.w3.org/2000/svg';

  var THEMES = {
    light: {
      background: null,
      text: '#1e293b',
      muted: '#64748b',
      axis: '#475569',
      grid: '#e2e8f0',
      inflow: '#16a34a',
      outflow: '#dc2626',
      tooltipBg: '#0f172a',
      tooltipText: '#f8fafc'
    },
    dark: {
      background: '#0f172a',
      text: '#e2e8f0',
      muted: '#94a3b8',
      axis: '#94a3b8',
      grid: '#334155',
      inflow: '#4ade80',
      outflow: '#f87171',
      tooltipBg: '#f8fafc',
      tooltipText: '#0f172a'
    }
  };

  var DEFAULTS = {
    title: '',
    flows: [],
    periods: null,
    periodLabel: 'Period',
    currency: 'USD',
    locale: 'en-US',
    compact: false,
    showSign: false,
    showGrid: true,
    showDescriptions: false,
    showNPV: false,
    rate: null,
    theme: 'light',
    colors: {},
    height: 320,
    minWidth: 280,
    formatAmount: null,
    onFlowClick: null,
    onFlowHover: null,
    ariaLabel: 'Cash flow diagram'
  };

  function assign(target) {
    for (var i = 1; i < arguments.length; i++) {
      var src = arguments[i];
      if (!src) continue;
      for (var key in src) {
        if (Object.prototype.hasOwnProperty.call(src, key) && src[key] !== undefined) {
          target[key] = src[key];
        }
      }
    }
    return target;
  }

  function svgEl(name, attrs, parent) {
    var node = document.createElementNS(SVG_NS, name);
    if (attrs) {
      for (var key in attrs) {
        if (attrs[key] !== null && attrs[key] !== undefined) node.setAttribute(key, attrs[key]);
      }
    }
    if (parent) parent.appendChild(node);
    return node;
  }

  function svgText(parent, x, y, str, attrs) {
    var node = svgEl('text', assign({ x: x, y: y }, attrs), parent);
    node.textContent = str;
    return node;
  }

  function escapeHtml(str) {
    return String(str).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  }

  function resolveContainer(target) {
    var el = typeof target === 'string' ? document.querySelector(target) : target;
    if (!el || el.nodeType !== 1) {
      throw new Error('HMCashFlowDiagram: container element not found.');
    }
    return el;
  }

  function normalizeFlows(flows) {
    var out = [];
    if (!Array.isArray(flows)) return out;
    for (var i = 0; i < flows.length; i++) {
      var f = flows[i];
      if (!f || typeof f !== 'object') continue;
      var t = Number(f.t);
      var amount = Number(f.amount);
      if (!isFinite(t) || !isFinite(amount) || t < 0) continue;
      out.push({ t: t, amount: amount, label: f.label == null ? '' : String(f.label), source: f });
    }
    return out;
  }

  function HMCashFlowDiagram(target, options) {
    if (!(this instanceof HMCashFlowDiagram)) return new HMCashFlowDiagram(target, options);
    this.container = resolveContainer(target);
    this._destroyed = false;
    this._raf = 0;
    this._width = 0;
    this._height = 0;
    this.options = assign({}, DEFAULTS, options);
    this.options.colors = assign({}, options && options.colors);
    this._applyOptions();

    if (window.getComputedStyle(this.container).position === 'static') {
      this.container.style.position = 'relative';
    }
    this._tooltip = this._createTooltip();
    this._bindResize();
    this.render();
  }

  HMCashFlowDiagram.prototype._applyOptions = function () {
    var o = this.options;
    this._flows = normalizeFlows(o.flows);
    var maxT = 0;
    for (var i = 0; i < this._flows.length; i++) maxT = Math.max(maxT, this._flows[i].t);
    var requested = Number(o.periods);
    this._periods = Math.max(1, Math.ceil(maxT), isFinite(requested) && requested >= 1 ? Math.ceil(requested) : 0);
    this._colors = assign({}, THEMES[o.theme] || THEMES.light, o.colors);
    this._buildFormatters();
  };

  HMCashFlowDiagram.prototype._buildFormatters = function () {
    var o = this.options;
    var moneyOpts = {
      style: 'currency',
      currency: o.currency,
      notation: o.compact ? 'compact' : 'standard'
    };
    // Explicit fraction digits suppress Intl's compact rounding, so only set them for standard notation.
    if (!o.compact) {
      moneyOpts.minimumFractionDigits = 0;
      moneyOpts.maximumFractionDigits = 2;
    }
    try {
      this._money = new Intl.NumberFormat(o.locale, moneyOpts);
    } catch (e) {
      try {
        this._money = new Intl.NumberFormat('en-US', moneyOpts);
      } catch (e2) {
        var plainOpts = { notation: moneyOpts.notation };
        if (!o.compact) {
          plainOpts.minimumFractionDigits = 0;
          plainOpts.maximumFractionDigits = 2;
        }
        this._money = new Intl.NumberFormat('en-US', plainOpts);
      }
    }
    try {
      this._percent = new Intl.NumberFormat(o.locale, { style: 'percent', maximumFractionDigits: 2 });
    } catch (e) {
      this._percent = new Intl.NumberFormat('en-US', { style: 'percent', maximumFractionDigits: 2 });
    }
  };

  HMCashFlowDiagram.prototype._format = function (amount) {
    if (typeof this.options.formatAmount === 'function') return this.options.formatAmount(amount);
    return this._money.format(amount);
  };

  HMCashFlowDiagram.prototype._createTooltip = function () {
    var tip = document.createElement('div');
    tip.className = 'hm-cfd-tooltip';
    tip.style.cssText =
      'position:absolute;display:none;pointer-events:none;z-index:10;max-width:240px;' +
      'padding:6px 9px;border-radius:6px;font-size:12px;line-height:1.45;' +
      'box-shadow:0 4px 14px rgba(0,0,0,.25);white-space:nowrap;';
    this.container.appendChild(tip);
    return tip;
  };

  HMCashFlowDiagram.prototype._showTooltip = function (flow, x, y) {
    var c = this._colors;
    var tip = this._tooltip;
    var kind = flow.amount > 0 ? 'Inflow' : flow.amount < 0 ? 'Outflow' : 'Zero flow';
    var signed = (flow.amount > 0 ? '+' : '') + this._format(flow.amount);
    tip.style.background = c.tooltipBg;
    tip.style.color = c.tooltipText;
    tip.innerHTML =
      (flow.label ? '<div style="font-weight:600">' + escapeHtml(flow.label) + '</div>' : '') +
      '<div>' + escapeHtml(this.options.periodLabel) + ' ' + flow.t + ' &middot; ' + kind + '</div>' +
      '<div style="font-weight:600">' + escapeHtml(signed) + '</div>';
    tip.style.display = 'block';
    var left = x + 14;
    var top = y - tip.offsetHeight - 10;
    if (left + tip.offsetWidth > this._width - 4) left = x - tip.offsetWidth - 14;
    if (left < 4) left = 4;
    if (top < 4) top = y + 16;
    tip.style.left = left + 'px';
    tip.style.top = top + 'px';
  };

  HMCashFlowDiagram.prototype._hideTooltip = function () {
    this._tooltip.style.display = 'none';
  };

  HMCashFlowDiagram.prototype._bindResize = function () {
    var self = this;
    var schedule = function () {
      if (self._destroyed) return;
      var w = self.container.clientWidth;
      if (w && w !== self._width) {
        if (self._raf) cancelAnimationFrame(self._raf);
        self._raf = requestAnimationFrame(function () {
          self._raf = 0;
          if (!self._destroyed) self.render();
        });
      }
    };
    if (typeof ResizeObserver !== 'undefined') {
      this._ro = new ResizeObserver(schedule);
      this._ro.observe(this.container);
    } else {
      this._onWindowResize = schedule;
      window.addEventListener('resize', schedule);
    }
  };

  HMCashFlowDiagram.prototype.render = function () {
    if (this._destroyed) return this;
    var o = this.options;
    var c = this._colors;
    var flows = this._flows;
    var n = this._periods;
    var width = Math.max(this.container.clientWidth || 640, Number(o.minWidth) || 280);
    var height = Math.max(180, Number(o.height) || 320);
    this._width = width;
    this._height = height;

    if (this._svg) this.container.removeChild(this._svg);
    this._hideTooltip();

    var svg = svgEl('svg', {
      width: width,
      height: height,
      viewBox: '0 0 ' + width + ' ' + height,
      role: 'img',
      'aria-label': o.ariaLabel + (o.title ? ': ' + o.title : '')
    });
    svg.style.display = 'block';
    svg.style.fontFamily = 'inherit';
    this._svg = svg;

    var left = 24;
    var right = 24;
    var rate = o.rate == null ? null : Number(o.rate);
    if (!isFinite(rate)) rate = null;
    var headerH = o.title || rate !== null ? 26 : 0;
    var bottomH = 44;
    var plotTop = 14 + headerH;
    var plotBottom = height - bottomH;
    var plotH = plotBottom - plotTop;
    var baseline = plotTop + plotH / 2;
    var labelSpace = 20 + (o.showDescriptions ? 13 : 0);
    var maxArrow = Math.max(plotH / 2 - labelSpace - 4, 16);
    var maxAbs = 1;
    var i;
    for (i = 0; i < flows.length; i++) maxAbs = Math.max(maxAbs, Math.abs(flows[i].amount));

    function x(t) {
      return left + (t / n) * (width - left - right);
    }

    if (c.background) {
      svgEl('rect', { x: 0, y: 0, width: width, height: height, rx: 10, fill: c.background }, svg);
    }

    var step = Math.max(1, Math.ceil((n + 1) / 20));
    var ticks = [];
    for (i = 0; i <= n; i += step) ticks.push(i);
    if (ticks[ticks.length - 1] !== n) {
      if (n - ticks[ticks.length - 1] < step / 2) ticks[ticks.length - 1] = n;
      else ticks.push(n);
    }

    if (o.showGrid) {
      for (i = 0; i < ticks.length; i++) {
        svgEl('line', {
          x1: x(ticks[i]), y1: plotTop, x2: x(ticks[i]), y2: plotBottom,
          stroke: c.grid, 'stroke-width': 1, 'stroke-dasharray': '3 3'
        }, svg);
      }
    }

    var axisEnd = width - right + 2;
    svgEl('line', {
      x1: left - 8, y1: baseline, x2: axisEnd, y2: baseline,
      stroke: c.axis, 'stroke-width': 1.5
    }, svg);
    svgEl('polygon', {
      points: (axisEnd + 8) + ',' + baseline + ' ' + axisEnd + ',' + (baseline - 4) + ' ' + axisEnd + ',' + (baseline + 4),
      fill: c.axis
    }, svg);

    for (i = 0; i < ticks.length; i++) {
      var tx = x(ticks[i]);
      svgEl('line', {
        x1: tx, y1: baseline - 3, x2: tx, y2: baseline + 3,
        stroke: c.axis, 'stroke-width': 1.5
      }, svg);
      svgText(svg, tx, height - 28, String(ticks[i]), {
        'text-anchor': 'middle', 'font-size': 11, fill: c.muted
      });
    }
    svgText(svg, (left + width - right) / 2, height - 8, o.periodLabel, {
      'text-anchor': 'middle', 'font-size': 11, fill: c.muted
    });

    if (o.title) {
      svgText(svg, left, 24, o.title, { 'font-size': 13, 'font-weight': 600, fill: c.text });
    }
    if (rate !== null) {
      svgText(svg, width - right, 24, 'i = ' + this._percent.format(rate) + ' / ' + String(o.periodLabel).toLowerCase(), {
        'text-anchor': 'end', 'font-size': 11, fill: c.muted
      });
    }
    if (o.showNPV && rate !== null && rate > -1) {
      var npv = 0;
      for (i = 0; i < flows.length; i++) npv += flows[i].amount / Math.pow(1 + rate, flows[i].t);
      svgText(svg, width - right, height - 8, 'NPV = ' + this._format(npv), {
        'text-anchor': 'end', 'font-size': 11, 'font-weight': 600, fill: c.muted
      });
    }

    var groups = {};
    var order = [];
    for (i = 0; i < flows.length; i++) {
      var key = String(flows[i].t);
      if (!groups[key]) {
        groups[key] = [];
        order.push(key);
      }
      groups[key].push(flows[i]);
    }

    var self = this;
    for (i = 0; i < order.length; i++) {
      var list = groups[order[i]];
      for (var j = 0; j < list.length; j++) {
        this._drawFlow(svg, list[j], j, list.length, x, baseline, maxAbs, maxArrow, left, width, right);
      }
    }

    this.container.appendChild(svg);
    return this;
  };

  HMCashFlowDiagram.prototype._drawFlow = function (svg, flow, idx, count, x, baseline, maxAbs, maxArrow, left, width, right) {
    var o = this.options;
    var c = this._colors;
    var self = this;
    var px = x(flow.t) + (idx - (count - 1) / 2) * 12;
    px = Math.min(Math.max(px, left), width - right);
    var amount = flow.amount;
    var color = amount > 0 ? c.inflow : amount < 0 ? c.outflow : c.muted;
    var labelText = this._format(o.showSign ? amount : Math.abs(amount));
    if (o.showSign && amount > 0) labelText = '+' + labelText;
    var lx = Math.min(Math.max(px, 40), width - 40);

    var g = svgEl('g', {
      tabindex: 0,
      role: 'img',
      'aria-label': (flow.label ? flow.label + ', ' : '') + o.periodLabel + ' ' + flow.t + ': ' + labelText,
      style: 'outline:none;cursor:' + (typeof o.onFlowClick === 'function' ? 'pointer' : 'default')
    }, svg);

    var line = null;
    var tipY = baseline;
    if (amount === 0) {
      svgEl('circle', { cx: px, cy: baseline, r: 3, fill: c.muted }, g);
      svgText(g, lx, baseline - 10, labelText, {
        'text-anchor': 'middle', 'font-size': 11, 'font-weight': 600, fill: color
      });
    } else {
      var len = Math.max(14, (Math.abs(amount) / maxAbs) * maxArrow);
      var up = amount > 0;
      tipY = up ? baseline - len : baseline + len;
      line = svgEl('line', {
        x1: px, y1: baseline, x2: px, y2: up ? tipY + 8 : tipY - 8,
        stroke: color, 'stroke-width': 2.5, 'stroke-linecap': 'round'
      }, g);
      svgEl('polygon', {
        points: up
          ? px + ',' + tipY + ' ' + (px - 5) + ',' + (tipY + 9) + ' ' + (px + 5) + ',' + (tipY + 9)
          : px + ',' + tipY + ' ' + (px - 5) + ',' + (tipY - 9) + ' ' + (px + 5) + ',' + (tipY - 9),
        fill: color
      }, g);
      var amountY = up ? tipY - 7 : tipY + 15;
      svgText(g, lx, amountY, labelText, {
        'text-anchor': 'middle', 'font-size': 11, 'font-weight': 600, fill: color
      });
      if (o.showDescriptions && flow.label) {
        svgText(g, lx, up ? amountY - 13 : amountY + 13, flow.label, {
          'text-anchor': 'middle', 'font-size': 10, fill: c.muted
        });
      }
    }

    function enter(ev) {
      if (line) line.setAttribute('stroke-width', 4);
      var rect = self.container.getBoundingClientRect();
      var mx = ev && ev.clientX != null ? ev.clientX - rect.left : px;
      var my = ev && ev.clientY != null ? ev.clientY - rect.top : tipY;
      self._showTooltip(flow, mx, my);
      if (typeof o.onFlowHover === 'function') o.onFlowHover(flow.source, ev || null);
    }
    function leave(ev) {
      if (line) line.setAttribute('stroke-width', 2.5);
      self._hideTooltip();
      if (typeof o.onFlowHover === 'function') o.onFlowHover(null, ev || null);
    }
    g.addEventListener('mouseenter', enter);
    g.addEventListener('mousemove', enter);
    g.addEventListener('mouseleave', leave);
    g.addEventListener('focus', enter);
    g.addEventListener('blur', leave);
    g.addEventListener('click', function (ev) {
      if (typeof o.onFlowClick === 'function') o.onFlowClick(flow.source, ev);
    });
    g.addEventListener('keydown', function (ev) {
      if ((ev.key === 'Enter' || ev.key === ' ') && typeof o.onFlowClick === 'function') {
        ev.preventDefault();
        o.onFlowClick(flow.source, ev);
      }
    });
  };

  HMCashFlowDiagram.prototype.setFlows = function (flows) {
    this.options.flows = flows;
    this._flows = normalizeFlows(flows);
    var maxT = 0;
    for (var i = 0; i < this._flows.length; i++) maxT = Math.max(maxT, this._flows[i].t);
    var requested = Number(this.options.periods);
    this._periods = Math.max(1, Math.ceil(maxT), isFinite(requested) && requested >= 1 ? Math.ceil(requested) : 0);
    return this.render();
  };

  HMCashFlowDiagram.prototype.update = function (options) {
    var colors = assign({}, this.options.colors, options && options.colors);
    assign(this.options, options);
    this.options.colors = colors;
    this._applyOptions();
    return this.render();
  };

  HMCashFlowDiagram.prototype.exportSVG = function () {
    if (!this._svg) return '';
    var clone = this._svg.cloneNode(true);
    clone.setAttribute('xmlns', SVG_NS);
    clone.style.fontFamily = "system-ui, -apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";
    return new XMLSerializer().serializeToString(clone);
  };

  HMCashFlowDiagram.prototype.exportPNG = function (scale) {
    var self = this;
    var factor = Math.max(1, Number(scale) || 2);
    var markup = this.exportSVG();
    var blob = new Blob([markup], { type: 'image/svg+xml;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    return new Promise(function (resolve, reject) {
      var img = new Image();
      img.onload = function () {
        try {
          var canvas = document.createElement('canvas');
          canvas.width = Math.round(self._width * factor);
          canvas.height = Math.round(self._height * factor);
          var ctx = canvas.getContext('2d');
          if (self._colors.background) {
            ctx.fillStyle = self._colors.background;
            ctx.fillRect(0, 0, canvas.width, canvas.height);
          }
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          URL.revokeObjectURL(url);
          resolve(canvas.toDataURL('image/png'));
        } catch (err) {
          URL.revokeObjectURL(url);
          reject(err);
        }
      };
      img.onerror = function () {
        URL.revokeObjectURL(url);
        reject(new Error('HMCashFlowDiagram: failed to rasterize SVG.'));
      };
      img.src = url;
    });
  };

  HMCashFlowDiagram.prototype.destroy = function () {
    this._destroyed = true;
    if (this._raf) cancelAnimationFrame(this._raf);
    if (this._ro) this._ro.disconnect();
    if (this._onWindowResize) window.removeEventListener('resize', this._onWindowResize);
    if (this._svg && this._svg.parentNode) this._svg.parentNode.removeChild(this._svg);
    if (this._tooltip && this._tooltip.parentNode) this._tooltip.parentNode.removeChild(this._tooltip);
    this._svg = null;
    this._tooltip = null;
  };

  HMCashFlowDiagram.create = function (target, options) {
    return new HMCashFlowDiagram(target, options);
  };
  HMCashFlowDiagram.version = VERSION;

  return HMCashFlowDiagram;
});
