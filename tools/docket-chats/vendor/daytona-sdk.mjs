import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
var Pp = Object.create;
var Ks = Object.defineProperty;
var Ep = Object.getOwnPropertyDescriptor;
var _p = Object.getOwnPropertyNames;
var Rp = Object.getPrototypeOf,
  Tp = Object.prototype.hasOwnProperty;
var V = ((e) =>
  typeof require < 'u'
    ? require
    : typeof Proxy < 'u'
      ? new Proxy(e, { get: (t, a) => (typeof require < 'u' ? require : t)[a] })
      : e)(function (e) {
  if (typeof require < 'u') return require.apply(this, arguments);
  throw Error('Dynamic require of "' + e + '" is not supported');
});
var _ = (e, t) => () => (t || e((t = { exports: {} }).exports, t), t.exports);
var jp = (e, t, a, n) => {
  if ((t && typeof t == 'object') || typeof t == 'function')
    for (let s of _p(t))
      !Tp.call(e, s) &&
        s !== a &&
        Ks(e, s, { get: () => t[s], enumerable: !(n = Ep(t, s)) || n.enumerable });
  return e;
};
var Up = (e, t, a) => (
  (a = e != null ? Pp(Rp(e)) : {}),
  jp(t || !e || !e.__esModule ? Ks(a, 'default', { value: e, enumerable: !0 }) : a, e)
);
var Zs = _((Oh, Js) => {
  var Qs = V('stream').Stream,
    Ip = V('util');
  Js.exports = Be;
  function Be() {
    ((this.source = null),
      (this.dataSize = 0),
      (this.maxDataSize = 1024 * 1024),
      (this.pauseStream = !0),
      (this._maxDataSizeExceeded = !1),
      (this._released = !1),
      (this._bufferedEvents = []));
  }
  Ip.inherits(Be, Qs);
  Be.create = function (e, t) {
    var a = new this();
    t = t || {};
    for (var n in t) a[n] = t[n];
    a.source = e;
    var s = e.emit;
    return (
      (e.emit = function () {
        return (a._handleEmit(arguments), s.apply(e, arguments));
      }),
      e.on('error', function () {}),
      a.pauseStream && e.pause(),
      a
    );
  };
  Object.defineProperty(Be.prototype, 'readable', {
    configurable: !0,
    enumerable: !0,
    get: function () {
      return this.source.readable;
    },
  });
  Be.prototype.setEncoding = function () {
    return this.source.setEncoding.apply(this.source, arguments);
  };
  Be.prototype.resume = function () {
    (this._released || this.release(), this.source.resume());
  };
  Be.prototype.pause = function () {
    this.source.pause();
  };
  Be.prototype.release = function () {
    ((this._released = !0),
      this._bufferedEvents.forEach(
        function (e) {
          this.emit.apply(this, e);
        }.bind(this),
      ),
      (this._bufferedEvents = []));
  };
  Be.prototype.pipe = function () {
    var e = Qs.prototype.pipe.apply(this, arguments);
    return (this.resume(), e);
  };
  Be.prototype._handleEmit = function (e) {
    if (this._released) {
      this.emit.apply(this, e);
      return;
    }
    (e[0] === 'data' && ((this.dataSize += e[1].length), this._checkIfMaxDataSizeExceeded()),
      this._bufferedEvents.push(e));
  };
  Be.prototype._checkIfMaxDataSizeExceeded = function () {
    if (!this._maxDataSizeExceeded && !(this.dataSize <= this.maxDataSize)) {
      this._maxDataSizeExceeded = !0;
      var e = 'DelayedStream#maxDataSize of ' + this.maxDataSize + ' bytes exceeded.';
      this.emit('error', new Error(e));
    }
  };
});
var no = _((Ah, ao) => {
  var Bp = V('util'),
    to = V('stream').Stream,
    eo = Zs();
  ao.exports = te;
  function te() {
    ((this.writable = !1),
      (this.readable = !0),
      (this.dataSize = 0),
      (this.maxDataSize = 2 * 1024 * 1024),
      (this.pauseStreams = !0),
      (this._released = !1),
      (this._streams = []),
      (this._currentStream = null),
      (this._insideLoop = !1),
      (this._pendingNext = !1));
  }
  Bp.inherits(te, to);
  te.create = function (e) {
    var t = new this();
    e = e || {};
    for (var a in e) t[a] = e[a];
    return t;
  };
  te.isStreamLike = function (e) {
    return (
      typeof e != 'function' &&
      typeof e != 'string' &&
      typeof e != 'boolean' &&
      typeof e != 'number' &&
      !Buffer.isBuffer(e)
    );
  };
  te.prototype.append = function (e) {
    var t = te.isStreamLike(e);
    if (t) {
      if (!(e instanceof eo)) {
        var a = eo.create(e, { maxDataSize: 1 / 0, pauseStream: this.pauseStreams });
        (e.on('data', this._checkDataSize.bind(this)), (e = a));
      }
      (this._handleErrors(e), this.pauseStreams && e.pause());
    }
    return (this._streams.push(e), this);
  };
  te.prototype.pipe = function (e, t) {
    return (to.prototype.pipe.call(this, e, t), this.resume(), e);
  };
  te.prototype._getNext = function () {
    if (((this._currentStream = null), this._insideLoop)) {
      this._pendingNext = !0;
      return;
    }
    this._insideLoop = !0;
    try {
      do ((this._pendingNext = !1), this._realGetNext());
      while (this._pendingNext);
    } finally {
      this._insideLoop = !1;
    }
  };
  te.prototype._realGetNext = function () {
    var e = this._streams.shift();
    if (typeof e > 'u') {
      this.end();
      return;
    }
    if (typeof e != 'function') {
      this._pipeNext(e);
      return;
    }
    var t = e;
    t(
      function (a) {
        var n = te.isStreamLike(a);
        (n && (a.on('data', this._checkDataSize.bind(this)), this._handleErrors(a)),
          this._pipeNext(a));
      }.bind(this),
    );
  };
  te.prototype._pipeNext = function (e) {
    this._currentStream = e;
    var t = te.isStreamLike(e);
    if (t) {
      (e.on('end', this._getNext.bind(this)), e.pipe(this, { end: !1 }));
      return;
    }
    var a = e;
    (this.write(a), this._getNext());
  };
  te.prototype._handleErrors = function (e) {
    var t = this;
    e.on('error', function (a) {
      t._emitError(a);
    });
  };
  te.prototype.write = function (e) {
    this.emit('data', e);
  };
  te.prototype.pause = function () {
    this.pauseStreams &&
      (this.pauseStreams &&
        this._currentStream &&
        typeof this._currentStream.pause == 'function' &&
        this._currentStream.pause(),
      this.emit('pause'));
  };
  te.prototype.resume = function () {
    (this._released || ((this._released = !0), (this.writable = !0), this._getNext()),
      this.pauseStreams &&
        this._currentStream &&
        typeof this._currentStream.resume == 'function' &&
        this._currentStream.resume(),
      this.emit('resume'));
  };
  te.prototype.end = function () {
    (this._reset(), this.emit('end'));
  };
  te.prototype.destroy = function () {
    (this._reset(), this.emit('close'));
  };
  te.prototype._reset = function () {
    ((this.writable = !1), (this._streams = []), (this._currentStream = null));
  };
  te.prototype._checkDataSize = function () {
    if ((this._updateDataSize(), !(this.dataSize <= this.maxDataSize))) {
      var e = 'DelayedStream#maxDataSize of ' + this.maxDataSize + ' bytes exceeded.';
      this._emitError(new Error(e));
    }
  };
  te.prototype._updateDataSize = function () {
    this.dataSize = 0;
    var e = this;
    (this._streams.forEach(function (t) {
      t.dataSize && (e.dataSize += t.dataSize);
    }),
      this._currentStream &&
        this._currentStream.dataSize &&
        (this.dataSize += this._currentStream.dataSize));
  };
  te.prototype._emitError = function (e) {
    (this._reset(), this.emit('error', e));
  };
});
var so = _((Ph, kp) => {
  kp.exports = {
    'application/1d-interleaved-parityfec': { source: 'iana' },
    'application/3gpdash-qoe-report+xml': { source: 'iana', charset: 'UTF-8', compressible: !0 },
    'application/3gpp-ims+xml': { source: 'iana', compressible: !0 },
    'application/3gpphal+json': { source: 'iana', compressible: !0 },
    'application/3gpphalforms+json': { source: 'iana', compressible: !0 },
    'application/a2l': { source: 'iana' },
    'application/ace+cbor': { source: 'iana' },
    'application/activemessage': { source: 'iana' },
    'application/activity+json': { source: 'iana', compressible: !0 },
    'application/alto-costmap+json': { source: 'iana', compressible: !0 },
    'application/alto-costmapfilter+json': { source: 'iana', compressible: !0 },
    'application/alto-directory+json': { source: 'iana', compressible: !0 },
    'application/alto-endpointcost+json': { source: 'iana', compressible: !0 },
    'application/alto-endpointcostparams+json': { source: 'iana', compressible: !0 },
    'application/alto-endpointprop+json': { source: 'iana', compressible: !0 },
    'application/alto-endpointpropparams+json': { source: 'iana', compressible: !0 },
    'application/alto-error+json': { source: 'iana', compressible: !0 },
    'application/alto-networkmap+json': { source: 'iana', compressible: !0 },
    'application/alto-networkmapfilter+json': { source: 'iana', compressible: !0 },
    'application/alto-updatestreamcontrol+json': { source: 'iana', compressible: !0 },
    'application/alto-updatestreamparams+json': { source: 'iana', compressible: !0 },
    'application/aml': { source: 'iana' },
    'application/andrew-inset': { source: 'iana', extensions: ['ez'] },
    'application/applefile': { source: 'iana' },
    'application/applixware': { source: 'apache', extensions: ['aw'] },
    'application/at+jwt': { source: 'iana' },
    'application/atf': { source: 'iana' },
    'application/atfx': { source: 'iana' },
    'application/atom+xml': { source: 'iana', compressible: !0, extensions: ['atom'] },
    'application/atomcat+xml': { source: 'iana', compressible: !0, extensions: ['atomcat'] },
    'application/atomdeleted+xml': {
      source: 'iana',
      compressible: !0,
      extensions: ['atomdeleted'],
    },
    'application/atomicmail': { source: 'iana' },
    'application/atomsvc+xml': { source: 'iana', compressible: !0, extensions: ['atomsvc'] },
    'application/atsc-dwd+xml': { source: 'iana', compressible: !0, extensions: ['dwd'] },
    'application/atsc-dynamic-event-message': { source: 'iana' },
    'application/atsc-held+xml': { source: 'iana', compressible: !0, extensions: ['held'] },
    'application/atsc-rdt+json': { source: 'iana', compressible: !0 },
    'application/atsc-rsat+xml': { source: 'iana', compressible: !0, extensions: ['rsat'] },
    'application/atxml': { source: 'iana' },
    'application/auth-policy+xml': { source: 'iana', compressible: !0 },
    'application/bacnet-xdd+zip': { source: 'iana', compressible: !1 },
    'application/batch-smtp': { source: 'iana' },
    'application/bdoc': { compressible: !1, extensions: ['bdoc'] },
    'application/beep+xml': { source: 'iana', charset: 'UTF-8', compressible: !0 },
    'application/calendar+json': { source: 'iana', compressible: !0 },
    'application/calendar+xml': { source: 'iana', compressible: !0, extensions: ['xcs'] },
    'application/call-completion': { source: 'iana' },
    'application/cals-1840': { source: 'iana' },
    'application/captive+json': { source: 'iana', compressible: !0 },
    'application/cbor': { source: 'iana' },
    'application/cbor-seq': { source: 'iana' },
    'application/cccex': { source: 'iana' },
    'application/ccmp+xml': { source: 'iana', compressible: !0 },
    'application/ccxml+xml': { source: 'iana', compressible: !0, extensions: ['ccxml'] },
    'application/cdfx+xml': { source: 'iana', compressible: !0, extensions: ['cdfx'] },
    'application/cdmi-capability': { source: 'iana', extensions: ['cdmia'] },
    'application/cdmi-container': { source: 'iana', extensions: ['cdmic'] },
    'application/cdmi-domain': { source: 'iana', extensions: ['cdmid'] },
    'application/cdmi-object': { source: 'iana', extensions: ['cdmio'] },
    'application/cdmi-queue': { source: 'iana', extensions: ['cdmiq'] },
    'application/cdni': { source: 'iana' },
    'application/cea': { source: 'iana' },
    'application/cea-2018+xml': { source: 'iana', compressible: !0 },
    'application/cellml+xml': { source: 'iana', compressible: !0 },
    'application/cfw': { source: 'iana' },
    'application/city+json': { source: 'iana', compressible: !0 },
    'application/clr': { source: 'iana' },
    'application/clue+xml': { source: 'iana', compressible: !0 },
    'application/clue_info+xml': { source: 'iana', compressible: !0 },
    'application/cms': { source: 'iana' },
    'application/cnrp+xml': { source: 'iana', compressible: !0 },
    'application/coap-group+json': { source: 'iana', compressible: !0 },
    'application/coap-payload': { source: 'iana' },
    'application/commonground': { source: 'iana' },
    'application/conference-info+xml': { source: 'iana', compressible: !0 },
    'application/cose': { source: 'iana' },
    'application/cose-key': { source: 'iana' },
    'application/cose-key-set': { source: 'iana' },
    'application/cpl+xml': { source: 'iana', compressible: !0, extensions: ['cpl'] },
    'application/csrattrs': { source: 'iana' },
    'application/csta+xml': { source: 'iana', compressible: !0 },
    'application/cstadata+xml': { source: 'iana', compressible: !0 },
    'application/csvm+json': { source: 'iana', compressible: !0 },
    'application/cu-seeme': { source: 'apache', extensions: ['cu'] },
    'application/cwt': { source: 'iana' },
    'application/cybercash': { source: 'iana' },
    'application/dart': { compressible: !0 },
    'application/dash+xml': { source: 'iana', compressible: !0, extensions: ['mpd'] },
    'application/dash-patch+xml': { source: 'iana', compressible: !0, extensions: ['mpp'] },
    'application/dashdelta': { source: 'iana' },
    'application/davmount+xml': { source: 'iana', compressible: !0, extensions: ['davmount'] },
    'application/dca-rft': { source: 'iana' },
    'application/dcd': { source: 'iana' },
    'application/dec-dx': { source: 'iana' },
    'application/dialog-info+xml': { source: 'iana', compressible: !0 },
    'application/dicom': { source: 'iana' },
    'application/dicom+json': { source: 'iana', compressible: !0 },
    'application/dicom+xml': { source: 'iana', compressible: !0 },
    'application/dii': { source: 'iana' },
    'application/dit': { source: 'iana' },
    'application/dns': { source: 'iana' },
    'application/dns+json': { source: 'iana', compressible: !0 },
    'application/dns-message': { source: 'iana' },
    'application/docbook+xml': { source: 'apache', compressible: !0, extensions: ['dbk'] },
    'application/dots+cbor': { source: 'iana' },
    'application/dskpp+xml': { source: 'iana', compressible: !0 },
    'application/dssc+der': { source: 'iana', extensions: ['dssc'] },
    'application/dssc+xml': { source: 'iana', compressible: !0, extensions: ['xdssc'] },
    'application/dvcs': { source: 'iana' },
    'application/ecmascript': { source: 'iana', compressible: !0, extensions: ['es', 'ecma'] },
    'application/edi-consent': { source: 'iana' },
    'application/edi-x12': { source: 'iana', compressible: !1 },
    'application/edifact': { source: 'iana', compressible: !1 },
    'application/efi': { source: 'iana' },
    'application/elm+json': { source: 'iana', charset: 'UTF-8', compressible: !0 },
    'application/elm+xml': { source: 'iana', compressible: !0 },
    'application/emergencycalldata.cap+xml': { source: 'iana', charset: 'UTF-8', compressible: !0 },
    'application/emergencycalldata.comment+xml': { source: 'iana', compressible: !0 },
    'application/emergencycalldata.control+xml': { source: 'iana', compressible: !0 },
    'application/emergencycalldata.deviceinfo+xml': { source: 'iana', compressible: !0 },
    'application/emergencycalldata.ecall.msd': { source: 'iana' },
    'application/emergencycalldata.providerinfo+xml': { source: 'iana', compressible: !0 },
    'application/emergencycalldata.serviceinfo+xml': { source: 'iana', compressible: !0 },
    'application/emergencycalldata.subscriberinfo+xml': { source: 'iana', compressible: !0 },
    'application/emergencycalldata.veds+xml': { source: 'iana', compressible: !0 },
    'application/emma+xml': { source: 'iana', compressible: !0, extensions: ['emma'] },
    'application/emotionml+xml': { source: 'iana', compressible: !0, extensions: ['emotionml'] },
    'application/encaprtp': { source: 'iana' },
    'application/epp+xml': { source: 'iana', compressible: !0 },
    'application/epub+zip': { source: 'iana', compressible: !1, extensions: ['epub'] },
    'application/eshop': { source: 'iana' },
    'application/exi': { source: 'iana', extensions: ['exi'] },
    'application/expect-ct-report+json': { source: 'iana', compressible: !0 },
    'application/express': { source: 'iana', extensions: ['exp'] },
    'application/fastinfoset': { source: 'iana' },
    'application/fastsoap': { source: 'iana' },
    'application/fdt+xml': { source: 'iana', compressible: !0, extensions: ['fdt'] },
    'application/fhir+json': { source: 'iana', charset: 'UTF-8', compressible: !0 },
    'application/fhir+xml': { source: 'iana', charset: 'UTF-8', compressible: !0 },
    'application/fido.trusted-apps+json': { compressible: !0 },
    'application/fits': { source: 'iana' },
    'application/flexfec': { source: 'iana' },
    'application/font-sfnt': { source: 'iana' },
    'application/font-tdpfr': { source: 'iana', extensions: ['pfr'] },
    'application/font-woff': { source: 'iana', compressible: !1 },
    'application/framework-attributes+xml': { source: 'iana', compressible: !0 },
    'application/geo+json': { source: 'iana', compressible: !0, extensions: ['geojson'] },
    'application/geo+json-seq': { source: 'iana' },
    'application/geopackage+sqlite3': { source: 'iana' },
    'application/geoxacml+xml': { source: 'iana', compressible: !0 },
    'application/gltf-buffer': { source: 'iana' },
    'application/gml+xml': { source: 'iana', compressible: !0, extensions: ['gml'] },
    'application/gpx+xml': { source: 'apache', compressible: !0, extensions: ['gpx'] },
    'application/gxf': { source: 'apache', extensions: ['gxf'] },
    'application/gzip': { source: 'iana', compressible: !1, extensions: ['gz'] },
    'application/h224': { source: 'iana' },
    'application/held+xml': { source: 'iana', compressible: !0 },
    'application/hjson': { extensions: ['hjson'] },
    'application/http': { source: 'iana' },
    'application/hyperstudio': { source: 'iana', extensions: ['stk'] },
    'application/ibe-key-request+xml': { source: 'iana', compressible: !0 },
    'application/ibe-pkg-reply+xml': { source: 'iana', compressible: !0 },
    'application/ibe-pp-data': { source: 'iana' },
    'application/iges': { source: 'iana' },
    'application/im-iscomposing+xml': { source: 'iana', charset: 'UTF-8', compressible: !0 },
    'application/index': { source: 'iana' },
    'application/index.cmd': { source: 'iana' },
    'application/index.obj': { source: 'iana' },
    'application/index.response': { source: 'iana' },
    'application/index.vnd': { source: 'iana' },
    'application/inkml+xml': { source: 'iana', compressible: !0, extensions: ['ink', 'inkml'] },
    'application/iotp': { source: 'iana' },
    'application/ipfix': { source: 'iana', extensions: ['ipfix'] },
    'application/ipp': { source: 'iana' },
    'application/isup': { source: 'iana' },
    'application/its+xml': { source: 'iana', compressible: !0, extensions: ['its'] },
    'application/java-archive': {
      source: 'apache',
      compressible: !1,
      extensions: ['jar', 'war', 'ear'],
    },
    'application/java-serialized-object': {
      source: 'apache',
      compressible: !1,
      extensions: ['ser'],
    },
    'application/java-vm': { source: 'apache', compressible: !1, extensions: ['class'] },
    'application/javascript': {
      source: 'iana',
      charset: 'UTF-8',
      compressible: !0,
      extensions: ['js', 'mjs'],
    },
    'application/jf2feed+json': { source: 'iana', compressible: !0 },
    'application/jose': { source: 'iana' },
    'application/jose+json': { source: 'iana', compressible: !0 },
    'application/jrd+json': { source: 'iana', compressible: !0 },
    'application/jscalendar+json': { source: 'iana', compressible: !0 },
    'application/json': {
      source: 'iana',
      charset: 'UTF-8',
      compressible: !0,
      extensions: ['json', 'map'],
    },
    'application/json-patch+json': { source: 'iana', compressible: !0 },
    'application/json-seq': { source: 'iana' },
    'application/json5': { extensions: ['json5'] },
    'application/jsonml+json': { source: 'apache', compressible: !0, extensions: ['jsonml'] },
    'application/jwk+json': { source: 'iana', compressible: !0 },
    'application/jwk-set+json': { source: 'iana', compressible: !0 },
    'application/jwt': { source: 'iana' },
    'application/kpml-request+xml': { source: 'iana', compressible: !0 },
    'application/kpml-response+xml': { source: 'iana', compressible: !0 },
    'application/ld+json': { source: 'iana', compressible: !0, extensions: ['jsonld'] },
    'application/lgr+xml': { source: 'iana', compressible: !0, extensions: ['lgr'] },
    'application/link-format': { source: 'iana' },
    'application/load-control+xml': { source: 'iana', compressible: !0 },
    'application/lost+xml': { source: 'iana', compressible: !0, extensions: ['lostxml'] },
    'application/lostsync+xml': { source: 'iana', compressible: !0 },
    'application/lpf+zip': { source: 'iana', compressible: !1 },
    'application/lxf': { source: 'iana' },
    'application/mac-binhex40': { source: 'iana', extensions: ['hqx'] },
    'application/mac-compactpro': { source: 'apache', extensions: ['cpt'] },
    'application/macwriteii': { source: 'iana' },
    'application/mads+xml': { source: 'iana', compressible: !0, extensions: ['mads'] },
    'application/manifest+json': {
      source: 'iana',
      charset: 'UTF-8',
      compressible: !0,
      extensions: ['webmanifest'],
    },
    'application/marc': { source: 'iana', extensions: ['mrc'] },
    'application/marcxml+xml': { source: 'iana', compressible: !0, extensions: ['mrcx'] },
    'application/mathematica': { source: 'iana', extensions: ['ma', 'nb', 'mb'] },
    'application/mathml+xml': { source: 'iana', compressible: !0, extensions: ['mathml'] },
    'application/mathml-content+xml': { source: 'iana', compressible: !0 },
    'application/mathml-presentation+xml': { source: 'iana', compressible: !0 },
    'application/mbms-associated-procedure-description+xml': { source: 'iana', compressible: !0 },
    'application/mbms-deregister+xml': { source: 'iana', compressible: !0 },
    'application/mbms-envelope+xml': { source: 'iana', compressible: !0 },
    'application/mbms-msk+xml': { source: 'iana', compressible: !0 },
    'application/mbms-msk-response+xml': { source: 'iana', compressible: !0 },
    'application/mbms-protection-description+xml': { source: 'iana', compressible: !0 },
    'application/mbms-reception-report+xml': { source: 'iana', compressible: !0 },
    'application/mbms-register+xml': { source: 'iana', compressible: !0 },
    'application/mbms-register-response+xml': { source: 'iana', compressible: !0 },
    'application/mbms-schedule+xml': { source: 'iana', compressible: !0 },
    'application/mbms-user-service-description+xml': { source: 'iana', compressible: !0 },
    'application/mbox': { source: 'iana', extensions: ['mbox'] },
    'application/media-policy-dataset+xml': {
      source: 'iana',
      compressible: !0,
      extensions: ['mpf'],
    },
    'application/media_control+xml': { source: 'iana', compressible: !0 },
    'application/mediaservercontrol+xml': {
      source: 'iana',
      compressible: !0,
      extensions: ['mscml'],
    },
    'application/merge-patch+json': { source: 'iana', compressible: !0 },
    'application/metalink+xml': { source: 'apache', compressible: !0, extensions: ['metalink'] },
    'application/metalink4+xml': { source: 'iana', compressible: !0, extensions: ['meta4'] },
    'application/mets+xml': { source: 'iana', compressible: !0, extensions: ['mets'] },
    'application/mf4': { source: 'iana' },
    'application/mikey': { source: 'iana' },
    'application/mipc': { source: 'iana' },
    'application/missing-blocks+cbor-seq': { source: 'iana' },
    'application/mmt-aei+xml': { source: 'iana', compressible: !0, extensions: ['maei'] },
    'application/mmt-usd+xml': { source: 'iana', compressible: !0, extensions: ['musd'] },
    'application/mods+xml': { source: 'iana', compressible: !0, extensions: ['mods'] },
    'application/moss-keys': { source: 'iana' },
    'application/moss-signature': { source: 'iana' },
    'application/mosskey-data': { source: 'iana' },
    'application/mosskey-request': { source: 'iana' },
    'application/mp21': { source: 'iana', extensions: ['m21', 'mp21'] },
    'application/mp4': { source: 'iana', extensions: ['mp4s', 'm4p'] },
    'application/mpeg4-generic': { source: 'iana' },
    'application/mpeg4-iod': { source: 'iana' },
    'application/mpeg4-iod-xmt': { source: 'iana' },
    'application/mrb-consumer+xml': { source: 'iana', compressible: !0 },
    'application/mrb-publish+xml': { source: 'iana', compressible: !0 },
    'application/msc-ivr+xml': { source: 'iana', charset: 'UTF-8', compressible: !0 },
    'application/msc-mixer+xml': { source: 'iana', charset: 'UTF-8', compressible: !0 },
    'application/msword': { source: 'iana', compressible: !1, extensions: ['doc', 'dot'] },
    'application/mud+json': { source: 'iana', compressible: !0 },
    'application/multipart-core': { source: 'iana' },
    'application/mxf': { source: 'iana', extensions: ['mxf'] },
    'application/n-quads': { source: 'iana', extensions: ['nq'] },
    'application/n-triples': { source: 'iana', extensions: ['nt'] },
    'application/nasdata': { source: 'iana' },
    'application/news-checkgroups': { source: 'iana', charset: 'US-ASCII' },
    'application/news-groupinfo': { source: 'iana', charset: 'US-ASCII' },
    'application/news-transmission': { source: 'iana' },
    'application/nlsml+xml': { source: 'iana', compressible: !0 },
    'application/node': { source: 'iana', extensions: ['cjs'] },
    'application/nss': { source: 'iana' },
    'application/oauth-authz-req+jwt': { source: 'iana' },
    'application/oblivious-dns-message': { source: 'iana' },
    'application/ocsp-request': { source: 'iana' },
    'application/ocsp-response': { source: 'iana' },
    'application/octet-stream': {
      source: 'iana',
      compressible: !1,
      extensions: [
        'bin',
        'dms',
        'lrf',
        'mar',
        'so',
        'dist',
        'distz',
        'pkg',
        'bpk',
        'dump',
        'elc',
        'deploy',
        'exe',
        'dll',
        'deb',
        'dmg',
        'iso',
        'img',
        'msi',
        'msp',
        'msm',
        'buffer',
      ],
    },
    'application/oda': { source: 'iana', extensions: ['oda'] },
    'application/odm+xml': { source: 'iana', compressible: !0 },
    'application/odx': { source: 'iana' },
    'application/oebps-package+xml': { source: 'iana', compressible: !0, extensions: ['opf'] },
    'application/ogg': { source: 'iana', compressible: !1, extensions: ['ogx'] },
    'application/omdoc+xml': { source: 'apache', compressible: !0, extensions: ['omdoc'] },
    'application/onenote': {
      source: 'apache',
      extensions: ['onetoc', 'onetoc2', 'onetmp', 'onepkg'],
    },
    'application/opc-nodeset+xml': { source: 'iana', compressible: !0 },
    'application/oscore': { source: 'iana' },
    'application/oxps': { source: 'iana', extensions: ['oxps'] },
    'application/p21': { source: 'iana' },
    'application/p21+zip': { source: 'iana', compressible: !1 },
    'application/p2p-overlay+xml': { source: 'iana', compressible: !0, extensions: ['relo'] },
    'application/parityfec': { source: 'iana' },
    'application/passport': { source: 'iana' },
    'application/patch-ops-error+xml': { source: 'iana', compressible: !0, extensions: ['xer'] },
    'application/pdf': { source: 'iana', compressible: !1, extensions: ['pdf'] },
    'application/pdx': { source: 'iana' },
    'application/pem-certificate-chain': { source: 'iana' },
    'application/pgp-encrypted': { source: 'iana', compressible: !1, extensions: ['pgp'] },
    'application/pgp-keys': { source: 'iana', extensions: ['asc'] },
    'application/pgp-signature': { source: 'iana', extensions: ['asc', 'sig'] },
    'application/pics-rules': { source: 'apache', extensions: ['prf'] },
    'application/pidf+xml': { source: 'iana', charset: 'UTF-8', compressible: !0 },
    'application/pidf-diff+xml': { source: 'iana', charset: 'UTF-8', compressible: !0 },
    'application/pkcs10': { source: 'iana', extensions: ['p10'] },
    'application/pkcs12': { source: 'iana' },
    'application/pkcs7-mime': { source: 'iana', extensions: ['p7m', 'p7c'] },
    'application/pkcs7-signature': { source: 'iana', extensions: ['p7s'] },
    'application/pkcs8': { source: 'iana', extensions: ['p8'] },
    'application/pkcs8-encrypted': { source: 'iana' },
    'application/pkix-attr-cert': { source: 'iana', extensions: ['ac'] },
    'application/pkix-cert': { source: 'iana', extensions: ['cer'] },
    'application/pkix-crl': { source: 'iana', extensions: ['crl'] },
    'application/pkix-pkipath': { source: 'iana', extensions: ['pkipath'] },
    'application/pkixcmp': { source: 'iana', extensions: ['pki'] },
    'application/pls+xml': { source: 'iana', compressible: !0, extensions: ['pls'] },
    'application/poc-settings+xml': { source: 'iana', charset: 'UTF-8', compressible: !0 },
    'application/postscript': { source: 'iana', compressible: !0, extensions: ['ai', 'eps', 'ps'] },
    'application/ppsp-tracker+json': { source: 'iana', compressible: !0 },
    'application/problem+json': { source: 'iana', compressible: !0 },
    'application/problem+xml': { source: 'iana', compressible: !0 },
    'application/provenance+xml': { source: 'iana', compressible: !0, extensions: ['provx'] },
    'application/prs.alvestrand.titrax-sheet': { source: 'iana' },
    'application/prs.cww': { source: 'iana', extensions: ['cww'] },
    'application/prs.cyn': { source: 'iana', charset: '7-BIT' },
    'application/prs.hpub+zip': { source: 'iana', compressible: !1 },
    'application/prs.nprend': { source: 'iana' },
    'application/prs.plucker': { source: 'iana' },
    'application/prs.rdf-xml-crypt': { source: 'iana' },
    'application/prs.xsf+xml': { source: 'iana', compressible: !0 },
    'application/pskc+xml': { source: 'iana', compressible: !0, extensions: ['pskcxml'] },
    'application/pvd+json': { source: 'iana', compressible: !0 },
    'application/qsig': { source: 'iana' },
    'application/raml+yaml': { compressible: !0, extensions: ['raml'] },
    'application/raptorfec': { source: 'iana' },
    'application/rdap+json': { source: 'iana', compressible: !0 },
    'application/rdf+xml': { source: 'iana', compressible: !0, extensions: ['rdf', 'owl'] },
    'application/reginfo+xml': { source: 'iana', compressible: !0, extensions: ['rif'] },
    'application/relax-ng-compact-syntax': { source: 'iana', extensions: ['rnc'] },
    'application/remote-printing': { source: 'iana' },
    'application/reputon+json': { source: 'iana', compressible: !0 },
    'application/resource-lists+xml': { source: 'iana', compressible: !0, extensions: ['rl'] },
    'application/resource-lists-diff+xml': {
      source: 'iana',
      compressible: !0,
      extensions: ['rld'],
    },
    'application/rfc+xml': { source: 'iana', compressible: !0 },
    'application/riscos': { source: 'iana' },
    'application/rlmi+xml': { source: 'iana', compressible: !0 },
    'application/rls-services+xml': { source: 'iana', compressible: !0, extensions: ['rs'] },
    'application/route-apd+xml': { source: 'iana', compressible: !0, extensions: ['rapd'] },
    'application/route-s-tsid+xml': { source: 'iana', compressible: !0, extensions: ['sls'] },
    'application/route-usd+xml': { source: 'iana', compressible: !0, extensions: ['rusd'] },
    'application/rpki-ghostbusters': { source: 'iana', extensions: ['gbr'] },
    'application/rpki-manifest': { source: 'iana', extensions: ['mft'] },
    'application/rpki-publication': { source: 'iana' },
    'application/rpki-roa': { source: 'iana', extensions: ['roa'] },
    'application/rpki-updown': { source: 'iana' },
    'application/rsd+xml': { source: 'apache', compressible: !0, extensions: ['rsd'] },
    'application/rss+xml': { source: 'apache', compressible: !0, extensions: ['rss'] },
    'application/rtf': { source: 'iana', compressible: !0, extensions: ['rtf'] },
    'application/rtploopback': { source: 'iana' },
    'application/rtx': { source: 'iana' },
    'application/samlassertion+xml': { source: 'iana', compressible: !0 },
    'application/samlmetadata+xml': { source: 'iana', compressible: !0 },
    'application/sarif+json': { source: 'iana', compressible: !0 },
    'application/sarif-external-properties+json': { source: 'iana', compressible: !0 },
    'application/sbe': { source: 'iana' },
    'application/sbml+xml': { source: 'iana', compressible: !0, extensions: ['sbml'] },
    'application/scaip+xml': { source: 'iana', compressible: !0 },
    'application/scim+json': { source: 'iana', compressible: !0 },
    'application/scvp-cv-request': { source: 'iana', extensions: ['scq'] },
    'application/scvp-cv-response': { source: 'iana', extensions: ['scs'] },
    'application/scvp-vp-request': { source: 'iana', extensions: ['spq'] },
    'application/scvp-vp-response': { source: 'iana', extensions: ['spp'] },
    'application/sdp': { source: 'iana', extensions: ['sdp'] },
    'application/secevent+jwt': { source: 'iana' },
    'application/senml+cbor': { source: 'iana' },
    'application/senml+json': { source: 'iana', compressible: !0 },
    'application/senml+xml': { source: 'iana', compressible: !0, extensions: ['senmlx'] },
    'application/senml-etch+cbor': { source: 'iana' },
    'application/senml-etch+json': { source: 'iana', compressible: !0 },
    'application/senml-exi': { source: 'iana' },
    'application/sensml+cbor': { source: 'iana' },
    'application/sensml+json': { source: 'iana', compressible: !0 },
    'application/sensml+xml': { source: 'iana', compressible: !0, extensions: ['sensmlx'] },
    'application/sensml-exi': { source: 'iana' },
    'application/sep+xml': { source: 'iana', compressible: !0 },
    'application/sep-exi': { source: 'iana' },
    'application/session-info': { source: 'iana' },
    'application/set-payment': { source: 'iana' },
    'application/set-payment-initiation': { source: 'iana', extensions: ['setpay'] },
    'application/set-registration': { source: 'iana' },
    'application/set-registration-initiation': { source: 'iana', extensions: ['setreg'] },
    'application/sgml': { source: 'iana' },
    'application/sgml-open-catalog': { source: 'iana' },
    'application/shf+xml': { source: 'iana', compressible: !0, extensions: ['shf'] },
    'application/sieve': { source: 'iana', extensions: ['siv', 'sieve'] },
    'application/simple-filter+xml': { source: 'iana', compressible: !0 },
    'application/simple-message-summary': { source: 'iana' },
    'application/simplesymbolcontainer': { source: 'iana' },
    'application/sipc': { source: 'iana' },
    'application/slate': { source: 'iana' },
    'application/smil': { source: 'iana' },
    'application/smil+xml': { source: 'iana', compressible: !0, extensions: ['smi', 'smil'] },
    'application/smpte336m': { source: 'iana' },
    'application/soap+fastinfoset': { source: 'iana' },
    'application/soap+xml': { source: 'iana', compressible: !0 },
    'application/sparql-query': { source: 'iana', extensions: ['rq'] },
    'application/sparql-results+xml': { source: 'iana', compressible: !0, extensions: ['srx'] },
    'application/spdx+json': { source: 'iana', compressible: !0 },
    'application/spirits-event+xml': { source: 'iana', compressible: !0 },
    'application/sql': { source: 'iana' },
    'application/srgs': { source: 'iana', extensions: ['gram'] },
    'application/srgs+xml': { source: 'iana', compressible: !0, extensions: ['grxml'] },
    'application/sru+xml': { source: 'iana', compressible: !0, extensions: ['sru'] },
    'application/ssdl+xml': { source: 'apache', compressible: !0, extensions: ['ssdl'] },
    'application/ssml+xml': { source: 'iana', compressible: !0, extensions: ['ssml'] },
    'application/stix+json': { source: 'iana', compressible: !0 },
    'application/swid+xml': { source: 'iana', compressible: !0, extensions: ['swidtag'] },
    'application/tamp-apex-update': { source: 'iana' },
    'application/tamp-apex-update-confirm': { source: 'iana' },
    'application/tamp-community-update': { source: 'iana' },
    'application/tamp-community-update-confirm': { source: 'iana' },
    'application/tamp-error': { source: 'iana' },
    'application/tamp-sequence-adjust': { source: 'iana' },
    'application/tamp-sequence-adjust-confirm': { source: 'iana' },
    'application/tamp-status-query': { source: 'iana' },
    'application/tamp-status-response': { source: 'iana' },
    'application/tamp-update': { source: 'iana' },
    'application/tamp-update-confirm': { source: 'iana' },
    'application/tar': { compressible: !0 },
    'application/taxii+json': { source: 'iana', compressible: !0 },
    'application/td+json': { source: 'iana', compressible: !0 },
    'application/tei+xml': { source: 'iana', compressible: !0, extensions: ['tei', 'teicorpus'] },
    'application/tetra_isi': { source: 'iana' },
    'application/thraud+xml': { source: 'iana', compressible: !0, extensions: ['tfi'] },
    'application/timestamp-query': { source: 'iana' },
    'application/timestamp-reply': { source: 'iana' },
    'application/timestamped-data': { source: 'iana', extensions: ['tsd'] },
    'application/tlsrpt+gzip': { source: 'iana' },
    'application/tlsrpt+json': { source: 'iana', compressible: !0 },
    'application/tnauthlist': { source: 'iana' },
    'application/token-introspection+jwt': { source: 'iana' },
    'application/toml': { compressible: !0, extensions: ['toml'] },
    'application/trickle-ice-sdpfrag': { source: 'iana' },
    'application/trig': { source: 'iana', extensions: ['trig'] },
    'application/ttml+xml': { source: 'iana', compressible: !0, extensions: ['ttml'] },
    'application/tve-trigger': { source: 'iana' },
    'application/tzif': { source: 'iana' },
    'application/tzif-leap': { source: 'iana' },
    'application/ubjson': { compressible: !1, extensions: ['ubj'] },
    'application/ulpfec': { source: 'iana' },
    'application/urc-grpsheet+xml': { source: 'iana', compressible: !0 },
    'application/urc-ressheet+xml': { source: 'iana', compressible: !0, extensions: ['rsheet'] },
    'application/urc-targetdesc+xml': { source: 'iana', compressible: !0, extensions: ['td'] },
    'application/urc-uisocketdesc+xml': { source: 'iana', compressible: !0 },
    'application/vcard+json': { source: 'iana', compressible: !0 },
    'application/vcard+xml': { source: 'iana', compressible: !0 },
    'application/vemmi': { source: 'iana' },
    'application/vividence.scriptfile': { source: 'apache' },
    'application/vnd.1000minds.decision-model+xml': {
      source: 'iana',
      compressible: !0,
      extensions: ['1km'],
    },
    'application/vnd.3gpp-prose+xml': { source: 'iana', compressible: !0 },
    'application/vnd.3gpp-prose-pc3ch+xml': { source: 'iana', compressible: !0 },
    'application/vnd.3gpp-v2x-local-service-information': { source: 'iana' },
    'application/vnd.3gpp.5gnas': { source: 'iana' },
    'application/vnd.3gpp.access-transfer-events+xml': { source: 'iana', compressible: !0 },
    'application/vnd.3gpp.bsf+xml': { source: 'iana', compressible: !0 },
    'application/vnd.3gpp.gmop+xml': { source: 'iana', compressible: !0 },
    'application/vnd.3gpp.gtpc': { source: 'iana' },
    'application/vnd.3gpp.interworking-data': { source: 'iana' },
    'application/vnd.3gpp.lpp': { source: 'iana' },
    'application/vnd.3gpp.mc-signalling-ear': { source: 'iana' },
    'application/vnd.3gpp.mcdata-affiliation-command+xml': { source: 'iana', compressible: !0 },
    'application/vnd.3gpp.mcdata-info+xml': { source: 'iana', compressible: !0 },
    'application/vnd.3gpp.mcdata-payload': { source: 'iana' },
    'application/vnd.3gpp.mcdata-service-config+xml': { source: 'iana', compressible: !0 },
    'application/vnd.3gpp.mcdata-signalling': { source: 'iana' },
    'application/vnd.3gpp.mcdata-ue-config+xml': { source: 'iana', compressible: !0 },
    'application/vnd.3gpp.mcdata-user-profile+xml': { source: 'iana', compressible: !0 },
    'application/vnd.3gpp.mcptt-affiliation-command+xml': { source: 'iana', compressible: !0 },
    'application/vnd.3gpp.mcptt-floor-request+xml': { source: 'iana', compressible: !0 },
    'application/vnd.3gpp.mcptt-info+xml': { source: 'iana', compressible: !0 },
    'application/vnd.3gpp.mcptt-location-info+xml': { source: 'iana', compressible: !0 },
    'application/vnd.3gpp.mcptt-mbms-usage-info+xml': { source: 'iana', compressible: !0 },
    'application/vnd.3gpp.mcptt-service-config+xml': { source: 'iana', compressible: !0 },
    'application/vnd.3gpp.mcptt-signed+xml': { source: 'iana', compressible: !0 },
    'application/vnd.3gpp.mcptt-ue-config+xml': { source: 'iana', compressible: !0 },
    'application/vnd.3gpp.mcptt-ue-init-config+xml': { source: 'iana', compressible: !0 },
    'application/vnd.3gpp.mcptt-user-profile+xml': { source: 'iana', compressible: !0 },
    'application/vnd.3gpp.mcvideo-affiliation-command+xml': { source: 'iana', compressible: !0 },
    'application/vnd.3gpp.mcvideo-affiliation-info+xml': { source: 'iana', compressible: !0 },
    'application/vnd.3gpp.mcvideo-info+xml': { source: 'iana', compressible: !0 },
    'application/vnd.3gpp.mcvideo-location-info+xml': { source: 'iana', compressible: !0 },
    'application/vnd.3gpp.mcvideo-mbms-usage-info+xml': { source: 'iana', compressible: !0 },
    'application/vnd.3gpp.mcvideo-service-config+xml': { source: 'iana', compressible: !0 },
    'application/vnd.3gpp.mcvideo-transmission-request+xml': { source: 'iana', compressible: !0 },
    'application/vnd.3gpp.mcvideo-ue-config+xml': { source: 'iana', compressible: !0 },
    'application/vnd.3gpp.mcvideo-user-profile+xml': { source: 'iana', compressible: !0 },
    'application/vnd.3gpp.mid-call+xml': { source: 'iana', compressible: !0 },
    'application/vnd.3gpp.ngap': { source: 'iana' },
    'application/vnd.3gpp.pfcp': { source: 'iana' },
    'application/vnd.3gpp.pic-bw-large': { source: 'iana', extensions: ['plb'] },
    'application/vnd.3gpp.pic-bw-small': { source: 'iana', extensions: ['psb'] },
    'application/vnd.3gpp.pic-bw-var': { source: 'iana', extensions: ['pvb'] },
    'application/vnd.3gpp.s1ap': { source: 'iana' },
    'application/vnd.3gpp.sms': { source: 'iana' },
    'application/vnd.3gpp.sms+xml': { source: 'iana', compressible: !0 },
    'application/vnd.3gpp.srvcc-ext+xml': { source: 'iana', compressible: !0 },
    'application/vnd.3gpp.srvcc-info+xml': { source: 'iana', compressible: !0 },
    'application/vnd.3gpp.state-and-event-info+xml': { source: 'iana', compressible: !0 },
    'application/vnd.3gpp.ussd+xml': { source: 'iana', compressible: !0 },
    'application/vnd.3gpp2.bcmcsinfo+xml': { source: 'iana', compressible: !0 },
    'application/vnd.3gpp2.sms': { source: 'iana' },
    'application/vnd.3gpp2.tcap': { source: 'iana', extensions: ['tcap'] },
    'application/vnd.3lightssoftware.imagescal': { source: 'iana' },
    'application/vnd.3m.post-it-notes': { source: 'iana', extensions: ['pwn'] },
    'application/vnd.accpac.simply.aso': { source: 'iana', extensions: ['aso'] },
    'application/vnd.accpac.simply.imp': { source: 'iana', extensions: ['imp'] },
    'application/vnd.acucobol': { source: 'iana', extensions: ['acu'] },
    'application/vnd.acucorp': { source: 'iana', extensions: ['atc', 'acutc'] },
    'application/vnd.adobe.air-application-installer-package+zip': {
      source: 'apache',
      compressible: !1,
      extensions: ['air'],
    },
    'application/vnd.adobe.flash.movie': { source: 'iana' },
    'application/vnd.adobe.formscentral.fcdt': { source: 'iana', extensions: ['fcdt'] },
    'application/vnd.adobe.fxp': { source: 'iana', extensions: ['fxp', 'fxpl'] },
    'application/vnd.adobe.partial-upload': { source: 'iana' },
    'application/vnd.adobe.xdp+xml': { source: 'iana', compressible: !0, extensions: ['xdp'] },
    'application/vnd.adobe.xfdf': { source: 'iana', extensions: ['xfdf'] },
    'application/vnd.aether.imp': { source: 'iana' },
    'application/vnd.afpc.afplinedata': { source: 'iana' },
    'application/vnd.afpc.afplinedata-pagedef': { source: 'iana' },
    'application/vnd.afpc.cmoca-cmresource': { source: 'iana' },
    'application/vnd.afpc.foca-charset': { source: 'iana' },
    'application/vnd.afpc.foca-codedfont': { source: 'iana' },
    'application/vnd.afpc.foca-codepage': { source: 'iana' },
    'application/vnd.afpc.modca': { source: 'iana' },
    'application/vnd.afpc.modca-cmtable': { source: 'iana' },
    'application/vnd.afpc.modca-formdef': { source: 'iana' },
    'application/vnd.afpc.modca-mediummap': { source: 'iana' },
    'application/vnd.afpc.modca-objectcontainer': { source: 'iana' },
    'application/vnd.afpc.modca-overlay': { source: 'iana' },
    'application/vnd.afpc.modca-pagesegment': { source: 'iana' },
    'application/vnd.age': { source: 'iana', extensions: ['age'] },
    'application/vnd.ah-barcode': { source: 'iana' },
    'application/vnd.ahead.space': { source: 'iana', extensions: ['ahead'] },
    'application/vnd.airzip.filesecure.azf': { source: 'iana', extensions: ['azf'] },
    'application/vnd.airzip.filesecure.azs': { source: 'iana', extensions: ['azs'] },
    'application/vnd.amadeus+json': { source: 'iana', compressible: !0 },
    'application/vnd.amazon.ebook': { source: 'apache', extensions: ['azw'] },
    'application/vnd.amazon.mobi8-ebook': { source: 'iana' },
    'application/vnd.americandynamics.acc': { source: 'iana', extensions: ['acc'] },
    'application/vnd.amiga.ami': { source: 'iana', extensions: ['ami'] },
    'application/vnd.amundsen.maze+xml': { source: 'iana', compressible: !0 },
    'application/vnd.android.ota': { source: 'iana' },
    'application/vnd.android.package-archive': {
      source: 'apache',
      compressible: !1,
      extensions: ['apk'],
    },
    'application/vnd.anki': { source: 'iana' },
    'application/vnd.anser-web-certificate-issue-initiation': {
      source: 'iana',
      extensions: ['cii'],
    },
    'application/vnd.anser-web-funds-transfer-initiation': {
      source: 'apache',
      extensions: ['fti'],
    },
    'application/vnd.antix.game-component': { source: 'iana', extensions: ['atx'] },
    'application/vnd.apache.arrow.file': { source: 'iana' },
    'application/vnd.apache.arrow.stream': { source: 'iana' },
    'application/vnd.apache.thrift.binary': { source: 'iana' },
    'application/vnd.apache.thrift.compact': { source: 'iana' },
    'application/vnd.apache.thrift.json': { source: 'iana' },
    'application/vnd.api+json': { source: 'iana', compressible: !0 },
    'application/vnd.aplextor.warrp+json': { source: 'iana', compressible: !0 },
    'application/vnd.apothekende.reservation+json': { source: 'iana', compressible: !0 },
    'application/vnd.apple.installer+xml': {
      source: 'iana',
      compressible: !0,
      extensions: ['mpkg'],
    },
    'application/vnd.apple.keynote': { source: 'iana', extensions: ['key'] },
    'application/vnd.apple.mpegurl': { source: 'iana', extensions: ['m3u8'] },
    'application/vnd.apple.numbers': { source: 'iana', extensions: ['numbers'] },
    'application/vnd.apple.pages': { source: 'iana', extensions: ['pages'] },
    'application/vnd.apple.pkpass': { compressible: !1, extensions: ['pkpass'] },
    'application/vnd.arastra.swi': { source: 'iana' },
    'application/vnd.aristanetworks.swi': { source: 'iana', extensions: ['swi'] },
    'application/vnd.artisan+json': { source: 'iana', compressible: !0 },
    'application/vnd.artsquare': { source: 'iana' },
    'application/vnd.astraea-software.iota': { source: 'iana', extensions: ['iota'] },
    'application/vnd.audiograph': { source: 'iana', extensions: ['aep'] },
    'application/vnd.autopackage': { source: 'iana' },
    'application/vnd.avalon+json': { source: 'iana', compressible: !0 },
    'application/vnd.avistar+xml': { source: 'iana', compressible: !0 },
    'application/vnd.balsamiq.bmml+xml': { source: 'iana', compressible: !0, extensions: ['bmml'] },
    'application/vnd.balsamiq.bmpr': { source: 'iana' },
    'application/vnd.banana-accounting': { source: 'iana' },
    'application/vnd.bbf.usp.error': { source: 'iana' },
    'application/vnd.bbf.usp.msg': { source: 'iana' },
    'application/vnd.bbf.usp.msg+json': { source: 'iana', compressible: !0 },
    'application/vnd.bekitzur-stech+json': { source: 'iana', compressible: !0 },
    'application/vnd.bint.med-content': { source: 'iana' },
    'application/vnd.biopax.rdf+xml': { source: 'iana', compressible: !0 },
    'application/vnd.blink-idb-value-wrapper': { source: 'iana' },
    'application/vnd.blueice.multipass': { source: 'iana', extensions: ['mpm'] },
    'application/vnd.bluetooth.ep.oob': { source: 'iana' },
    'application/vnd.bluetooth.le.oob': { source: 'iana' },
    'application/vnd.bmi': { source: 'iana', extensions: ['bmi'] },
    'application/vnd.bpf': { source: 'iana' },
    'application/vnd.bpf3': { source: 'iana' },
    'application/vnd.businessobjects': { source: 'iana', extensions: ['rep'] },
    'application/vnd.byu.uapi+json': { source: 'iana', compressible: !0 },
    'application/vnd.cab-jscript': { source: 'iana' },
    'application/vnd.canon-cpdl': { source: 'iana' },
    'application/vnd.canon-lips': { source: 'iana' },
    'application/vnd.capasystems-pg+json': { source: 'iana', compressible: !0 },
    'application/vnd.cendio.thinlinc.clientconf': { source: 'iana' },
    'application/vnd.century-systems.tcp_stream': { source: 'iana' },
    'application/vnd.chemdraw+xml': { source: 'iana', compressible: !0, extensions: ['cdxml'] },
    'application/vnd.chess-pgn': { source: 'iana' },
    'application/vnd.chipnuts.karaoke-mmd': { source: 'iana', extensions: ['mmd'] },
    'application/vnd.ciedi': { source: 'iana' },
    'application/vnd.cinderella': { source: 'iana', extensions: ['cdy'] },
    'application/vnd.cirpack.isdn-ext': { source: 'iana' },
    'application/vnd.citationstyles.style+xml': {
      source: 'iana',
      compressible: !0,
      extensions: ['csl'],
    },
    'application/vnd.claymore': { source: 'iana', extensions: ['cla'] },
    'application/vnd.cloanto.rp9': { source: 'iana', extensions: ['rp9'] },
    'application/vnd.clonk.c4group': {
      source: 'iana',
      extensions: ['c4g', 'c4d', 'c4f', 'c4p', 'c4u'],
    },
    'application/vnd.cluetrust.cartomobile-config': { source: 'iana', extensions: ['c11amc'] },
    'application/vnd.cluetrust.cartomobile-config-pkg': { source: 'iana', extensions: ['c11amz'] },
    'application/vnd.coffeescript': { source: 'iana' },
    'application/vnd.collabio.xodocuments.document': { source: 'iana' },
    'application/vnd.collabio.xodocuments.document-template': { source: 'iana' },
    'application/vnd.collabio.xodocuments.presentation': { source: 'iana' },
    'application/vnd.collabio.xodocuments.presentation-template': { source: 'iana' },
    'application/vnd.collabio.xodocuments.spreadsheet': { source: 'iana' },
    'application/vnd.collabio.xodocuments.spreadsheet-template': { source: 'iana' },
    'application/vnd.collection+json': { source: 'iana', compressible: !0 },
    'application/vnd.collection.doc+json': { source: 'iana', compressible: !0 },
    'application/vnd.collection.next+json': { source: 'iana', compressible: !0 },
    'application/vnd.comicbook+zip': { source: 'iana', compressible: !1 },
    'application/vnd.comicbook-rar': { source: 'iana' },
    'application/vnd.commerce-battelle': { source: 'iana' },
    'application/vnd.commonspace': { source: 'iana', extensions: ['csp'] },
    'application/vnd.contact.cmsg': { source: 'iana', extensions: ['cdbcmsg'] },
    'application/vnd.coreos.ignition+json': { source: 'iana', compressible: !0 },
    'application/vnd.cosmocaller': { source: 'iana', extensions: ['cmc'] },
    'application/vnd.crick.clicker': { source: 'iana', extensions: ['clkx'] },
    'application/vnd.crick.clicker.keyboard': { source: 'iana', extensions: ['clkk'] },
    'application/vnd.crick.clicker.palette': { source: 'iana', extensions: ['clkp'] },
    'application/vnd.crick.clicker.template': { source: 'iana', extensions: ['clkt'] },
    'application/vnd.crick.clicker.wordbank': { source: 'iana', extensions: ['clkw'] },
    'application/vnd.criticaltools.wbs+xml': {
      source: 'iana',
      compressible: !0,
      extensions: ['wbs'],
    },
    'application/vnd.cryptii.pipe+json': { source: 'iana', compressible: !0 },
    'application/vnd.crypto-shade-file': { source: 'iana' },
    'application/vnd.cryptomator.encrypted': { source: 'iana' },
    'application/vnd.cryptomator.vault': { source: 'iana' },
    'application/vnd.ctc-posml': { source: 'iana', extensions: ['pml'] },
    'application/vnd.ctct.ws+xml': { source: 'iana', compressible: !0 },
    'application/vnd.cups-pdf': { source: 'iana' },
    'application/vnd.cups-postscript': { source: 'iana' },
    'application/vnd.cups-ppd': { source: 'iana', extensions: ['ppd'] },
    'application/vnd.cups-raster': { source: 'iana' },
    'application/vnd.cups-raw': { source: 'iana' },
    'application/vnd.curl': { source: 'iana' },
    'application/vnd.curl.car': { source: 'apache', extensions: ['car'] },
    'application/vnd.curl.pcurl': { source: 'apache', extensions: ['pcurl'] },
    'application/vnd.cyan.dean.root+xml': { source: 'iana', compressible: !0 },
    'application/vnd.cybank': { source: 'iana' },
    'application/vnd.cyclonedx+json': { source: 'iana', compressible: !0 },
    'application/vnd.cyclonedx+xml': { source: 'iana', compressible: !0 },
    'application/vnd.d2l.coursepackage1p0+zip': { source: 'iana', compressible: !1 },
    'application/vnd.d3m-dataset': { source: 'iana' },
    'application/vnd.d3m-problem': { source: 'iana' },
    'application/vnd.dart': { source: 'iana', compressible: !0, extensions: ['dart'] },
    'application/vnd.data-vision.rdz': { source: 'iana', extensions: ['rdz'] },
    'application/vnd.datapackage+json': { source: 'iana', compressible: !0 },
    'application/vnd.dataresource+json': { source: 'iana', compressible: !0 },
    'application/vnd.dbf': { source: 'iana', extensions: ['dbf'] },
    'application/vnd.debian.binary-package': { source: 'iana' },
    'application/vnd.dece.data': { source: 'iana', extensions: ['uvf', 'uvvf', 'uvd', 'uvvd'] },
    'application/vnd.dece.ttml+xml': {
      source: 'iana',
      compressible: !0,
      extensions: ['uvt', 'uvvt'],
    },
    'application/vnd.dece.unspecified': { source: 'iana', extensions: ['uvx', 'uvvx'] },
    'application/vnd.dece.zip': { source: 'iana', extensions: ['uvz', 'uvvz'] },
    'application/vnd.denovo.fcselayout-link': { source: 'iana', extensions: ['fe_launch'] },
    'application/vnd.desmume.movie': { source: 'iana' },
    'application/vnd.dir-bi.plate-dl-nosuffix': { source: 'iana' },
    'application/vnd.dm.delegation+xml': { source: 'iana', compressible: !0 },
    'application/vnd.dna': { source: 'iana', extensions: ['dna'] },
    'application/vnd.document+json': { source: 'iana', compressible: !0 },
    'application/vnd.dolby.mlp': { source: 'apache', extensions: ['mlp'] },
    'application/vnd.dolby.mobile.1': { source: 'iana' },
    'application/vnd.dolby.mobile.2': { source: 'iana' },
    'application/vnd.doremir.scorecloud-binary-document': { source: 'iana' },
    'application/vnd.dpgraph': { source: 'iana', extensions: ['dpg'] },
    'application/vnd.dreamfactory': { source: 'iana', extensions: ['dfac'] },
    'application/vnd.drive+json': { source: 'iana', compressible: !0 },
    'application/vnd.ds-keypoint': { source: 'apache', extensions: ['kpxx'] },
    'application/vnd.dtg.local': { source: 'iana' },
    'application/vnd.dtg.local.flash': { source: 'iana' },
    'application/vnd.dtg.local.html': { source: 'iana' },
    'application/vnd.dvb.ait': { source: 'iana', extensions: ['ait'] },
    'application/vnd.dvb.dvbisl+xml': { source: 'iana', compressible: !0 },
    'application/vnd.dvb.dvbj': { source: 'iana' },
    'application/vnd.dvb.esgcontainer': { source: 'iana' },
    'application/vnd.dvb.ipdcdftnotifaccess': { source: 'iana' },
    'application/vnd.dvb.ipdcesgaccess': { source: 'iana' },
    'application/vnd.dvb.ipdcesgaccess2': { source: 'iana' },
    'application/vnd.dvb.ipdcesgpdd': { source: 'iana' },
    'application/vnd.dvb.ipdcroaming': { source: 'iana' },
    'application/vnd.dvb.iptv.alfec-base': { source: 'iana' },
    'application/vnd.dvb.iptv.alfec-enhancement': { source: 'iana' },
    'application/vnd.dvb.notif-aggregate-root+xml': { source: 'iana', compressible: !0 },
    'application/vnd.dvb.notif-container+xml': { source: 'iana', compressible: !0 },
    'application/vnd.dvb.notif-generic+xml': { source: 'iana', compressible: !0 },
    'application/vnd.dvb.notif-ia-msglist+xml': { source: 'iana', compressible: !0 },
    'application/vnd.dvb.notif-ia-registration-request+xml': { source: 'iana', compressible: !0 },
    'application/vnd.dvb.notif-ia-registration-response+xml': { source: 'iana', compressible: !0 },
    'application/vnd.dvb.notif-init+xml': { source: 'iana', compressible: !0 },
    'application/vnd.dvb.pfr': { source: 'iana' },
    'application/vnd.dvb.service': { source: 'iana', extensions: ['svc'] },
    'application/vnd.dxr': { source: 'iana' },
    'application/vnd.dynageo': { source: 'iana', extensions: ['geo'] },
    'application/vnd.dzr': { source: 'iana' },
    'application/vnd.easykaraoke.cdgdownload': { source: 'iana' },
    'application/vnd.ecdis-update': { source: 'iana' },
    'application/vnd.ecip.rlp': { source: 'iana' },
    'application/vnd.eclipse.ditto+json': { source: 'iana', compressible: !0 },
    'application/vnd.ecowin.chart': { source: 'iana', extensions: ['mag'] },
    'application/vnd.ecowin.filerequest': { source: 'iana' },
    'application/vnd.ecowin.fileupdate': { source: 'iana' },
    'application/vnd.ecowin.series': { source: 'iana' },
    'application/vnd.ecowin.seriesrequest': { source: 'iana' },
    'application/vnd.ecowin.seriesupdate': { source: 'iana' },
    'application/vnd.efi.img': { source: 'iana' },
    'application/vnd.efi.iso': { source: 'iana' },
    'application/vnd.emclient.accessrequest+xml': { source: 'iana', compressible: !0 },
    'application/vnd.enliven': { source: 'iana', extensions: ['nml'] },
    'application/vnd.enphase.envoy': { source: 'iana' },
    'application/vnd.eprints.data+xml': { source: 'iana', compressible: !0 },
    'application/vnd.epson.esf': { source: 'iana', extensions: ['esf'] },
    'application/vnd.epson.msf': { source: 'iana', extensions: ['msf'] },
    'application/vnd.epson.quickanime': { source: 'iana', extensions: ['qam'] },
    'application/vnd.epson.salt': { source: 'iana', extensions: ['slt'] },
    'application/vnd.epson.ssf': { source: 'iana', extensions: ['ssf'] },
    'application/vnd.ericsson.quickcall': { source: 'iana' },
    'application/vnd.espass-espass+zip': { source: 'iana', compressible: !1 },
    'application/vnd.eszigno3+xml': {
      source: 'iana',
      compressible: !0,
      extensions: ['es3', 'et3'],
    },
    'application/vnd.etsi.aoc+xml': { source: 'iana', compressible: !0 },
    'application/vnd.etsi.asic-e+zip': { source: 'iana', compressible: !1 },
    'application/vnd.etsi.asic-s+zip': { source: 'iana', compressible: !1 },
    'application/vnd.etsi.cug+xml': { source: 'iana', compressible: !0 },
    'application/vnd.etsi.iptvcommand+xml': { source: 'iana', compressible: !0 },
    'application/vnd.etsi.iptvdiscovery+xml': { source: 'iana', compressible: !0 },
    'application/vnd.etsi.iptvprofile+xml': { source: 'iana', compressible: !0 },
    'application/vnd.etsi.iptvsad-bc+xml': { source: 'iana', compressible: !0 },
    'application/vnd.etsi.iptvsad-cod+xml': { source: 'iana', compressible: !0 },
    'application/vnd.etsi.iptvsad-npvr+xml': { source: 'iana', compressible: !0 },
    'application/vnd.etsi.iptvservice+xml': { source: 'iana', compressible: !0 },
    'application/vnd.etsi.iptvsync+xml': { source: 'iana', compressible: !0 },
    'application/vnd.etsi.iptvueprofile+xml': { source: 'iana', compressible: !0 },
    'application/vnd.etsi.mcid+xml': { source: 'iana', compressible: !0 },
    'application/vnd.etsi.mheg5': { source: 'iana' },
    'application/vnd.etsi.overload-control-policy-dataset+xml': {
      source: 'iana',
      compressible: !0,
    },
    'application/vnd.etsi.pstn+xml': { source: 'iana', compressible: !0 },
    'application/vnd.etsi.sci+xml': { source: 'iana', compressible: !0 },
    'application/vnd.etsi.simservs+xml': { source: 'iana', compressible: !0 },
    'application/vnd.etsi.timestamp-token': { source: 'iana' },
    'application/vnd.etsi.tsl+xml': { source: 'iana', compressible: !0 },
    'application/vnd.etsi.tsl.der': { source: 'iana' },
    'application/vnd.eu.kasparian.car+json': { source: 'iana', compressible: !0 },
    'application/vnd.eudora.data': { source: 'iana' },
    'application/vnd.evolv.ecig.profile': { source: 'iana' },
    'application/vnd.evolv.ecig.settings': { source: 'iana' },
    'application/vnd.evolv.ecig.theme': { source: 'iana' },
    'application/vnd.exstream-empower+zip': { source: 'iana', compressible: !1 },
    'application/vnd.exstream-package': { source: 'iana' },
    'application/vnd.ezpix-album': { source: 'iana', extensions: ['ez2'] },
    'application/vnd.ezpix-package': { source: 'iana', extensions: ['ez3'] },
    'application/vnd.f-secure.mobile': { source: 'iana' },
    'application/vnd.familysearch.gedcom+zip': { source: 'iana', compressible: !1 },
    'application/vnd.fastcopy-disk-image': { source: 'iana' },
    'application/vnd.fdf': { source: 'iana', extensions: ['fdf'] },
    'application/vnd.fdsn.mseed': { source: 'iana', extensions: ['mseed'] },
    'application/vnd.fdsn.seed': { source: 'iana', extensions: ['seed', 'dataless'] },
    'application/vnd.ffsns': { source: 'iana' },
    'application/vnd.ficlab.flb+zip': { source: 'iana', compressible: !1 },
    'application/vnd.filmit.zfc': { source: 'iana' },
    'application/vnd.fints': { source: 'iana' },
    'application/vnd.firemonkeys.cloudcell': { source: 'iana' },
    'application/vnd.flographit': { source: 'iana', extensions: ['gph'] },
    'application/vnd.fluxtime.clip': { source: 'iana', extensions: ['ftc'] },
    'application/vnd.font-fontforge-sfd': { source: 'iana' },
    'application/vnd.framemaker': { source: 'iana', extensions: ['fm', 'frame', 'maker', 'book'] },
    'application/vnd.frogans.fnc': { source: 'iana', extensions: ['fnc'] },
    'application/vnd.frogans.ltf': { source: 'iana', extensions: ['ltf'] },
    'application/vnd.fsc.weblaunch': { source: 'iana', extensions: ['fsc'] },
    'application/vnd.fujifilm.fb.docuworks': { source: 'iana' },
    'application/vnd.fujifilm.fb.docuworks.binder': { source: 'iana' },
    'application/vnd.fujifilm.fb.docuworks.container': { source: 'iana' },
    'application/vnd.fujifilm.fb.jfi+xml': { source: 'iana', compressible: !0 },
    'application/vnd.fujitsu.oasys': { source: 'iana', extensions: ['oas'] },
    'application/vnd.fujitsu.oasys2': { source: 'iana', extensions: ['oa2'] },
    'application/vnd.fujitsu.oasys3': { source: 'iana', extensions: ['oa3'] },
    'application/vnd.fujitsu.oasysgp': { source: 'iana', extensions: ['fg5'] },
    'application/vnd.fujitsu.oasysprs': { source: 'iana', extensions: ['bh2'] },
    'application/vnd.fujixerox.art-ex': { source: 'iana' },
    'application/vnd.fujixerox.art4': { source: 'iana' },
    'application/vnd.fujixerox.ddd': { source: 'iana', extensions: ['ddd'] },
    'application/vnd.fujixerox.docuworks': { source: 'iana', extensions: ['xdw'] },
    'application/vnd.fujixerox.docuworks.binder': { source: 'iana', extensions: ['xbd'] },
    'application/vnd.fujixerox.docuworks.container': { source: 'iana' },
    'application/vnd.fujixerox.hbpl': { source: 'iana' },
    'application/vnd.fut-misnet': { source: 'iana' },
    'application/vnd.futoin+cbor': { source: 'iana' },
    'application/vnd.futoin+json': { source: 'iana', compressible: !0 },
    'application/vnd.fuzzysheet': { source: 'iana', extensions: ['fzs'] },
    'application/vnd.genomatix.tuxedo': { source: 'iana', extensions: ['txd'] },
    'application/vnd.gentics.grd+json': { source: 'iana', compressible: !0 },
    'application/vnd.geo+json': { source: 'iana', compressible: !0 },
    'application/vnd.geocube+xml': { source: 'iana', compressible: !0 },
    'application/vnd.geogebra.file': { source: 'iana', extensions: ['ggb'] },
    'application/vnd.geogebra.slides': { source: 'iana' },
    'application/vnd.geogebra.tool': { source: 'iana', extensions: ['ggt'] },
    'application/vnd.geometry-explorer': { source: 'iana', extensions: ['gex', 'gre'] },
    'application/vnd.geonext': { source: 'iana', extensions: ['gxt'] },
    'application/vnd.geoplan': { source: 'iana', extensions: ['g2w'] },
    'application/vnd.geospace': { source: 'iana', extensions: ['g3w'] },
    'application/vnd.gerber': { source: 'iana' },
    'application/vnd.globalplatform.card-content-mgt': { source: 'iana' },
    'application/vnd.globalplatform.card-content-mgt-response': { source: 'iana' },
    'application/vnd.gmx': { source: 'iana', extensions: ['gmx'] },
    'application/vnd.google-apps.document': { compressible: !1, extensions: ['gdoc'] },
    'application/vnd.google-apps.presentation': { compressible: !1, extensions: ['gslides'] },
    'application/vnd.google-apps.spreadsheet': { compressible: !1, extensions: ['gsheet'] },
    'application/vnd.google-earth.kml+xml': {
      source: 'iana',
      compressible: !0,
      extensions: ['kml'],
    },
    'application/vnd.google-earth.kmz': { source: 'iana', compressible: !1, extensions: ['kmz'] },
    'application/vnd.gov.sk.e-form+xml': { source: 'iana', compressible: !0 },
    'application/vnd.gov.sk.e-form+zip': { source: 'iana', compressible: !1 },
    'application/vnd.gov.sk.xmldatacontainer+xml': { source: 'iana', compressible: !0 },
    'application/vnd.grafeq': { source: 'iana', extensions: ['gqf', 'gqs'] },
    'application/vnd.gridmp': { source: 'iana' },
    'application/vnd.groove-account': { source: 'iana', extensions: ['gac'] },
    'application/vnd.groove-help': { source: 'iana', extensions: ['ghf'] },
    'application/vnd.groove-identity-message': { source: 'iana', extensions: ['gim'] },
    'application/vnd.groove-injector': { source: 'iana', extensions: ['grv'] },
    'application/vnd.groove-tool-message': { source: 'iana', extensions: ['gtm'] },
    'application/vnd.groove-tool-template': { source: 'iana', extensions: ['tpl'] },
    'application/vnd.groove-vcard': { source: 'iana', extensions: ['vcg'] },
    'application/vnd.hal+json': { source: 'iana', compressible: !0 },
    'application/vnd.hal+xml': { source: 'iana', compressible: !0, extensions: ['hal'] },
    'application/vnd.handheld-entertainment+xml': {
      source: 'iana',
      compressible: !0,
      extensions: ['zmm'],
    },
    'application/vnd.hbci': { source: 'iana', extensions: ['hbci'] },
    'application/vnd.hc+json': { source: 'iana', compressible: !0 },
    'application/vnd.hcl-bireports': { source: 'iana' },
    'application/vnd.hdt': { source: 'iana' },
    'application/vnd.heroku+json': { source: 'iana', compressible: !0 },
    'application/vnd.hhe.lesson-player': { source: 'iana', extensions: ['les'] },
    'application/vnd.hl7cda+xml': { source: 'iana', charset: 'UTF-8', compressible: !0 },
    'application/vnd.hl7v2+xml': { source: 'iana', charset: 'UTF-8', compressible: !0 },
    'application/vnd.hp-hpgl': { source: 'iana', extensions: ['hpgl'] },
    'application/vnd.hp-hpid': { source: 'iana', extensions: ['hpid'] },
    'application/vnd.hp-hps': { source: 'iana', extensions: ['hps'] },
    'application/vnd.hp-jlyt': { source: 'iana', extensions: ['jlt'] },
    'application/vnd.hp-pcl': { source: 'iana', extensions: ['pcl'] },
    'application/vnd.hp-pclxl': { source: 'iana', extensions: ['pclxl'] },
    'application/vnd.httphone': { source: 'iana' },
    'application/vnd.hydrostatix.sof-data': { source: 'iana', extensions: ['sfd-hdstx'] },
    'application/vnd.hyper+json': { source: 'iana', compressible: !0 },
    'application/vnd.hyper-item+json': { source: 'iana', compressible: !0 },
    'application/vnd.hyperdrive+json': { source: 'iana', compressible: !0 },
    'application/vnd.hzn-3d-crossword': { source: 'iana' },
    'application/vnd.ibm.afplinedata': { source: 'iana' },
    'application/vnd.ibm.electronic-media': { source: 'iana' },
    'application/vnd.ibm.minipay': { source: 'iana', extensions: ['mpy'] },
    'application/vnd.ibm.modcap': { source: 'iana', extensions: ['afp', 'listafp', 'list3820'] },
    'application/vnd.ibm.rights-management': { source: 'iana', extensions: ['irm'] },
    'application/vnd.ibm.secure-container': { source: 'iana', extensions: ['sc'] },
    'application/vnd.iccprofile': { source: 'iana', extensions: ['icc', 'icm'] },
    'application/vnd.ieee.1905': { source: 'iana' },
    'application/vnd.igloader': { source: 'iana', extensions: ['igl'] },
    'application/vnd.imagemeter.folder+zip': { source: 'iana', compressible: !1 },
    'application/vnd.imagemeter.image+zip': { source: 'iana', compressible: !1 },
    'application/vnd.immervision-ivp': { source: 'iana', extensions: ['ivp'] },
    'application/vnd.immervision-ivu': { source: 'iana', extensions: ['ivu'] },
    'application/vnd.ims.imsccv1p1': { source: 'iana' },
    'application/vnd.ims.imsccv1p2': { source: 'iana' },
    'application/vnd.ims.imsccv1p3': { source: 'iana' },
    'application/vnd.ims.lis.v2.result+json': { source: 'iana', compressible: !0 },
    'application/vnd.ims.lti.v2.toolconsumerprofile+json': { source: 'iana', compressible: !0 },
    'application/vnd.ims.lti.v2.toolproxy+json': { source: 'iana', compressible: !0 },
    'application/vnd.ims.lti.v2.toolproxy.id+json': { source: 'iana', compressible: !0 },
    'application/vnd.ims.lti.v2.toolsettings+json': { source: 'iana', compressible: !0 },
    'application/vnd.ims.lti.v2.toolsettings.simple+json': { source: 'iana', compressible: !0 },
    'application/vnd.informedcontrol.rms+xml': { source: 'iana', compressible: !0 },
    'application/vnd.informix-visionary': { source: 'iana' },
    'application/vnd.infotech.project': { source: 'iana' },
    'application/vnd.infotech.project+xml': { source: 'iana', compressible: !0 },
    'application/vnd.innopath.wamp.notification': { source: 'iana' },
    'application/vnd.insors.igm': { source: 'iana', extensions: ['igm'] },
    'application/vnd.intercon.formnet': { source: 'iana', extensions: ['xpw', 'xpx'] },
    'application/vnd.intergeo': { source: 'iana', extensions: ['i2g'] },
    'application/vnd.intertrust.digibox': { source: 'iana' },
    'application/vnd.intertrust.nncp': { source: 'iana' },
    'application/vnd.intu.qbo': { source: 'iana', extensions: ['qbo'] },
    'application/vnd.intu.qfx': { source: 'iana', extensions: ['qfx'] },
    'application/vnd.iptc.g2.catalogitem+xml': { source: 'iana', compressible: !0 },
    'application/vnd.iptc.g2.conceptitem+xml': { source: 'iana', compressible: !0 },
    'application/vnd.iptc.g2.knowledgeitem+xml': { source: 'iana', compressible: !0 },
    'application/vnd.iptc.g2.newsitem+xml': { source: 'iana', compressible: !0 },
    'application/vnd.iptc.g2.newsmessage+xml': { source: 'iana', compressible: !0 },
    'application/vnd.iptc.g2.packageitem+xml': { source: 'iana', compressible: !0 },
    'application/vnd.iptc.g2.planningitem+xml': { source: 'iana', compressible: !0 },
    'application/vnd.ipunplugged.rcprofile': { source: 'iana', extensions: ['rcprofile'] },
    'application/vnd.irepository.package+xml': {
      source: 'iana',
      compressible: !0,
      extensions: ['irp'],
    },
    'application/vnd.is-xpr': { source: 'iana', extensions: ['xpr'] },
    'application/vnd.isac.fcs': { source: 'iana', extensions: ['fcs'] },
    'application/vnd.iso11783-10+zip': { source: 'iana', compressible: !1 },
    'application/vnd.jam': { source: 'iana', extensions: ['jam'] },
    'application/vnd.japannet-directory-service': { source: 'iana' },
    'application/vnd.japannet-jpnstore-wakeup': { source: 'iana' },
    'application/vnd.japannet-payment-wakeup': { source: 'iana' },
    'application/vnd.japannet-registration': { source: 'iana' },
    'application/vnd.japannet-registration-wakeup': { source: 'iana' },
    'application/vnd.japannet-setstore-wakeup': { source: 'iana' },
    'application/vnd.japannet-verification': { source: 'iana' },
    'application/vnd.japannet-verification-wakeup': { source: 'iana' },
    'application/vnd.jcp.javame.midlet-rms': { source: 'iana', extensions: ['rms'] },
    'application/vnd.jisp': { source: 'iana', extensions: ['jisp'] },
    'application/vnd.joost.joda-archive': { source: 'iana', extensions: ['joda'] },
    'application/vnd.jsk.isdn-ngn': { source: 'iana' },
    'application/vnd.kahootz': { source: 'iana', extensions: ['ktz', 'ktr'] },
    'application/vnd.kde.karbon': { source: 'iana', extensions: ['karbon'] },
    'application/vnd.kde.kchart': { source: 'iana', extensions: ['chrt'] },
    'application/vnd.kde.kformula': { source: 'iana', extensions: ['kfo'] },
    'application/vnd.kde.kivio': { source: 'iana', extensions: ['flw'] },
    'application/vnd.kde.kontour': { source: 'iana', extensions: ['kon'] },
    'application/vnd.kde.kpresenter': { source: 'iana', extensions: ['kpr', 'kpt'] },
    'application/vnd.kde.kspread': { source: 'iana', extensions: ['ksp'] },
    'application/vnd.kde.kword': { source: 'iana', extensions: ['kwd', 'kwt'] },
    'application/vnd.kenameaapp': { source: 'iana', extensions: ['htke'] },
    'application/vnd.kidspiration': { source: 'iana', extensions: ['kia'] },
    'application/vnd.kinar': { source: 'iana', extensions: ['kne', 'knp'] },
    'application/vnd.koan': { source: 'iana', extensions: ['skp', 'skd', 'skt', 'skm'] },
    'application/vnd.kodak-descriptor': { source: 'iana', extensions: ['sse'] },
    'application/vnd.las': { source: 'iana' },
    'application/vnd.las.las+json': { source: 'iana', compressible: !0 },
    'application/vnd.las.las+xml': { source: 'iana', compressible: !0, extensions: ['lasxml'] },
    'application/vnd.laszip': { source: 'iana' },
    'application/vnd.leap+json': { source: 'iana', compressible: !0 },
    'application/vnd.liberty-request+xml': { source: 'iana', compressible: !0 },
    'application/vnd.llamagraphics.life-balance.desktop': { source: 'iana', extensions: ['lbd'] },
    'application/vnd.llamagraphics.life-balance.exchange+xml': {
      source: 'iana',
      compressible: !0,
      extensions: ['lbe'],
    },
    'application/vnd.logipipe.circuit+zip': { source: 'iana', compressible: !1 },
    'application/vnd.loom': { source: 'iana' },
    'application/vnd.lotus-1-2-3': { source: 'iana', extensions: ['123'] },
    'application/vnd.lotus-approach': { source: 'iana', extensions: ['apr'] },
    'application/vnd.lotus-freelance': { source: 'iana', extensions: ['pre'] },
    'application/vnd.lotus-notes': { source: 'iana', extensions: ['nsf'] },
    'application/vnd.lotus-organizer': { source: 'iana', extensions: ['org'] },
    'application/vnd.lotus-screencam': { source: 'iana', extensions: ['scm'] },
    'application/vnd.lotus-wordpro': { source: 'iana', extensions: ['lwp'] },
    'application/vnd.macports.portpkg': { source: 'iana', extensions: ['portpkg'] },
    'application/vnd.mapbox-vector-tile': { source: 'iana', extensions: ['mvt'] },
    'application/vnd.marlin.drm.actiontoken+xml': { source: 'iana', compressible: !0 },
    'application/vnd.marlin.drm.conftoken+xml': { source: 'iana', compressible: !0 },
    'application/vnd.marlin.drm.license+xml': { source: 'iana', compressible: !0 },
    'application/vnd.marlin.drm.mdcf': { source: 'iana' },
    'application/vnd.mason+json': { source: 'iana', compressible: !0 },
    'application/vnd.maxar.archive.3tz+zip': { source: 'iana', compressible: !1 },
    'application/vnd.maxmind.maxmind-db': { source: 'iana' },
    'application/vnd.mcd': { source: 'iana', extensions: ['mcd'] },
    'application/vnd.medcalcdata': { source: 'iana', extensions: ['mc1'] },
    'application/vnd.mediastation.cdkey': { source: 'iana', extensions: ['cdkey'] },
    'application/vnd.meridian-slingshot': { source: 'iana' },
    'application/vnd.mfer': { source: 'iana', extensions: ['mwf'] },
    'application/vnd.mfmp': { source: 'iana', extensions: ['mfm'] },
    'application/vnd.micro+json': { source: 'iana', compressible: !0 },
    'application/vnd.micrografx.flo': { source: 'iana', extensions: ['flo'] },
    'application/vnd.micrografx.igx': { source: 'iana', extensions: ['igx'] },
    'application/vnd.microsoft.portable-executable': { source: 'iana' },
    'application/vnd.microsoft.windows.thumbnail-cache': { source: 'iana' },
    'application/vnd.miele+json': { source: 'iana', compressible: !0 },
    'application/vnd.mif': { source: 'iana', extensions: ['mif'] },
    'application/vnd.minisoft-hp3000-save': { source: 'iana' },
    'application/vnd.mitsubishi.misty-guard.trustweb': { source: 'iana' },
    'application/vnd.mobius.daf': { source: 'iana', extensions: ['daf'] },
    'application/vnd.mobius.dis': { source: 'iana', extensions: ['dis'] },
    'application/vnd.mobius.mbk': { source: 'iana', extensions: ['mbk'] },
    'application/vnd.mobius.mqy': { source: 'iana', extensions: ['mqy'] },
    'application/vnd.mobius.msl': { source: 'iana', extensions: ['msl'] },
    'application/vnd.mobius.plc': { source: 'iana', extensions: ['plc'] },
    'application/vnd.mobius.txf': { source: 'iana', extensions: ['txf'] },
    'application/vnd.mophun.application': { source: 'iana', extensions: ['mpn'] },
    'application/vnd.mophun.certificate': { source: 'iana', extensions: ['mpc'] },
    'application/vnd.motorola.flexsuite': { source: 'iana' },
    'application/vnd.motorola.flexsuite.adsi': { source: 'iana' },
    'application/vnd.motorola.flexsuite.fis': { source: 'iana' },
    'application/vnd.motorola.flexsuite.gotap': { source: 'iana' },
    'application/vnd.motorola.flexsuite.kmr': { source: 'iana' },
    'application/vnd.motorola.flexsuite.ttc': { source: 'iana' },
    'application/vnd.motorola.flexsuite.wem': { source: 'iana' },
    'application/vnd.motorola.iprm': { source: 'iana' },
    'application/vnd.mozilla.xul+xml': { source: 'iana', compressible: !0, extensions: ['xul'] },
    'application/vnd.ms-3mfdocument': { source: 'iana' },
    'application/vnd.ms-artgalry': { source: 'iana', extensions: ['cil'] },
    'application/vnd.ms-asf': { source: 'iana' },
    'application/vnd.ms-cab-compressed': { source: 'iana', extensions: ['cab'] },
    'application/vnd.ms-color.iccprofile': { source: 'apache' },
    'application/vnd.ms-excel': {
      source: 'iana',
      compressible: !1,
      extensions: ['xls', 'xlm', 'xla', 'xlc', 'xlt', 'xlw'],
    },
    'application/vnd.ms-excel.addin.macroenabled.12': { source: 'iana', extensions: ['xlam'] },
    'application/vnd.ms-excel.sheet.binary.macroenabled.12': {
      source: 'iana',
      extensions: ['xlsb'],
    },
    'application/vnd.ms-excel.sheet.macroenabled.12': { source: 'iana', extensions: ['xlsm'] },
    'application/vnd.ms-excel.template.macroenabled.12': { source: 'iana', extensions: ['xltm'] },
    'application/vnd.ms-fontobject': { source: 'iana', compressible: !0, extensions: ['eot'] },
    'application/vnd.ms-htmlhelp': { source: 'iana', extensions: ['chm'] },
    'application/vnd.ms-ims': { source: 'iana', extensions: ['ims'] },
    'application/vnd.ms-lrm': { source: 'iana', extensions: ['lrm'] },
    'application/vnd.ms-office.activex+xml': { source: 'iana', compressible: !0 },
    'application/vnd.ms-officetheme': { source: 'iana', extensions: ['thmx'] },
    'application/vnd.ms-opentype': { source: 'apache', compressible: !0 },
    'application/vnd.ms-outlook': { compressible: !1, extensions: ['msg'] },
    'application/vnd.ms-package.obfuscated-opentype': { source: 'apache' },
    'application/vnd.ms-pki.seccat': { source: 'apache', extensions: ['cat'] },
    'application/vnd.ms-pki.stl': { source: 'apache', extensions: ['stl'] },
    'application/vnd.ms-playready.initiator+xml': { source: 'iana', compressible: !0 },
    'application/vnd.ms-powerpoint': {
      source: 'iana',
      compressible: !1,
      extensions: ['ppt', 'pps', 'pot'],
    },
    'application/vnd.ms-powerpoint.addin.macroenabled.12': { source: 'iana', extensions: ['ppam'] },
    'application/vnd.ms-powerpoint.presentation.macroenabled.12': {
      source: 'iana',
      extensions: ['pptm'],
    },
    'application/vnd.ms-powerpoint.slide.macroenabled.12': { source: 'iana', extensions: ['sldm'] },
    'application/vnd.ms-powerpoint.slideshow.macroenabled.12': {
      source: 'iana',
      extensions: ['ppsm'],
    },
    'application/vnd.ms-powerpoint.template.macroenabled.12': {
      source: 'iana',
      extensions: ['potm'],
    },
    'application/vnd.ms-printdevicecapabilities+xml': { source: 'iana', compressible: !0 },
    'application/vnd.ms-printing.printticket+xml': { source: 'apache', compressible: !0 },
    'application/vnd.ms-printschematicket+xml': { source: 'iana', compressible: !0 },
    'application/vnd.ms-project': { source: 'iana', extensions: ['mpp', 'mpt'] },
    'application/vnd.ms-tnef': { source: 'iana' },
    'application/vnd.ms-windows.devicepairing': { source: 'iana' },
    'application/vnd.ms-windows.nwprinting.oob': { source: 'iana' },
    'application/vnd.ms-windows.printerpairing': { source: 'iana' },
    'application/vnd.ms-windows.wsd.oob': { source: 'iana' },
    'application/vnd.ms-wmdrm.lic-chlg-req': { source: 'iana' },
    'application/vnd.ms-wmdrm.lic-resp': { source: 'iana' },
    'application/vnd.ms-wmdrm.meter-chlg-req': { source: 'iana' },
    'application/vnd.ms-wmdrm.meter-resp': { source: 'iana' },
    'application/vnd.ms-word.document.macroenabled.12': { source: 'iana', extensions: ['docm'] },
    'application/vnd.ms-word.template.macroenabled.12': { source: 'iana', extensions: ['dotm'] },
    'application/vnd.ms-works': { source: 'iana', extensions: ['wps', 'wks', 'wcm', 'wdb'] },
    'application/vnd.ms-wpl': { source: 'iana', extensions: ['wpl'] },
    'application/vnd.ms-xpsdocument': { source: 'iana', compressible: !1, extensions: ['xps'] },
    'application/vnd.msa-disk-image': { source: 'iana' },
    'application/vnd.mseq': { source: 'iana', extensions: ['mseq'] },
    'application/vnd.msign': { source: 'iana' },
    'application/vnd.multiad.creator': { source: 'iana' },
    'application/vnd.multiad.creator.cif': { source: 'iana' },
    'application/vnd.music-niff': { source: 'iana' },
    'application/vnd.musician': { source: 'iana', extensions: ['mus'] },
    'application/vnd.muvee.style': { source: 'iana', extensions: ['msty'] },
    'application/vnd.mynfc': { source: 'iana', extensions: ['taglet'] },
    'application/vnd.nacamar.ybrid+json': { source: 'iana', compressible: !0 },
    'application/vnd.ncd.control': { source: 'iana' },
    'application/vnd.ncd.reference': { source: 'iana' },
    'application/vnd.nearst.inv+json': { source: 'iana', compressible: !0 },
    'application/vnd.nebumind.line': { source: 'iana' },
    'application/vnd.nervana': { source: 'iana' },
    'application/vnd.netfpx': { source: 'iana' },
    'application/vnd.neurolanguage.nlu': { source: 'iana', extensions: ['nlu'] },
    'application/vnd.nimn': { source: 'iana' },
    'application/vnd.nintendo.nitro.rom': { source: 'iana' },
    'application/vnd.nintendo.snes.rom': { source: 'iana' },
    'application/vnd.nitf': { source: 'iana', extensions: ['ntf', 'nitf'] },
    'application/vnd.noblenet-directory': { source: 'iana', extensions: ['nnd'] },
    'application/vnd.noblenet-sealer': { source: 'iana', extensions: ['nns'] },
    'application/vnd.noblenet-web': { source: 'iana', extensions: ['nnw'] },
    'application/vnd.nokia.catalogs': { source: 'iana' },
    'application/vnd.nokia.conml+wbxml': { source: 'iana' },
    'application/vnd.nokia.conml+xml': { source: 'iana', compressible: !0 },
    'application/vnd.nokia.iptv.config+xml': { source: 'iana', compressible: !0 },
    'application/vnd.nokia.isds-radio-presets': { source: 'iana' },
    'application/vnd.nokia.landmark+wbxml': { source: 'iana' },
    'application/vnd.nokia.landmark+xml': { source: 'iana', compressible: !0 },
    'application/vnd.nokia.landmarkcollection+xml': { source: 'iana', compressible: !0 },
    'application/vnd.nokia.n-gage.ac+xml': { source: 'iana', compressible: !0, extensions: ['ac'] },
    'application/vnd.nokia.n-gage.data': { source: 'iana', extensions: ['ngdat'] },
    'application/vnd.nokia.n-gage.symbian.install': { source: 'iana', extensions: ['n-gage'] },
    'application/vnd.nokia.ncd': { source: 'iana' },
    'application/vnd.nokia.pcd+wbxml': { source: 'iana' },
    'application/vnd.nokia.pcd+xml': { source: 'iana', compressible: !0 },
    'application/vnd.nokia.radio-preset': { source: 'iana', extensions: ['rpst'] },
    'application/vnd.nokia.radio-presets': { source: 'iana', extensions: ['rpss'] },
    'application/vnd.novadigm.edm': { source: 'iana', extensions: ['edm'] },
    'application/vnd.novadigm.edx': { source: 'iana', extensions: ['edx'] },
    'application/vnd.novadigm.ext': { source: 'iana', extensions: ['ext'] },
    'application/vnd.ntt-local.content-share': { source: 'iana' },
    'application/vnd.ntt-local.file-transfer': { source: 'iana' },
    'application/vnd.ntt-local.ogw_remote-access': { source: 'iana' },
    'application/vnd.ntt-local.sip-ta_remote': { source: 'iana' },
    'application/vnd.ntt-local.sip-ta_tcp_stream': { source: 'iana' },
    'application/vnd.oasis.opendocument.chart': { source: 'iana', extensions: ['odc'] },
    'application/vnd.oasis.opendocument.chart-template': { source: 'iana', extensions: ['otc'] },
    'application/vnd.oasis.opendocument.database': { source: 'iana', extensions: ['odb'] },
    'application/vnd.oasis.opendocument.formula': { source: 'iana', extensions: ['odf'] },
    'application/vnd.oasis.opendocument.formula-template': { source: 'iana', extensions: ['odft'] },
    'application/vnd.oasis.opendocument.graphics': {
      source: 'iana',
      compressible: !1,
      extensions: ['odg'],
    },
    'application/vnd.oasis.opendocument.graphics-template': { source: 'iana', extensions: ['otg'] },
    'application/vnd.oasis.opendocument.image': { source: 'iana', extensions: ['odi'] },
    'application/vnd.oasis.opendocument.image-template': { source: 'iana', extensions: ['oti'] },
    'application/vnd.oasis.opendocument.presentation': {
      source: 'iana',
      compressible: !1,
      extensions: ['odp'],
    },
    'application/vnd.oasis.opendocument.presentation-template': {
      source: 'iana',
      extensions: ['otp'],
    },
    'application/vnd.oasis.opendocument.spreadsheet': {
      source: 'iana',
      compressible: !1,
      extensions: ['ods'],
    },
    'application/vnd.oasis.opendocument.spreadsheet-template': {
      source: 'iana',
      extensions: ['ots'],
    },
    'application/vnd.oasis.opendocument.text': {
      source: 'iana',
      compressible: !1,
      extensions: ['odt'],
    },
    'application/vnd.oasis.opendocument.text-master': { source: 'iana', extensions: ['odm'] },
    'application/vnd.oasis.opendocument.text-template': { source: 'iana', extensions: ['ott'] },
    'application/vnd.oasis.opendocument.text-web': { source: 'iana', extensions: ['oth'] },
    'application/vnd.obn': { source: 'iana' },
    'application/vnd.ocf+cbor': { source: 'iana' },
    'application/vnd.oci.image.manifest.v1+json': { source: 'iana', compressible: !0 },
    'application/vnd.oftn.l10n+json': { source: 'iana', compressible: !0 },
    'application/vnd.oipf.contentaccessdownload+xml': { source: 'iana', compressible: !0 },
    'application/vnd.oipf.contentaccessstreaming+xml': { source: 'iana', compressible: !0 },
    'application/vnd.oipf.cspg-hexbinary': { source: 'iana' },
    'application/vnd.oipf.dae.svg+xml': { source: 'iana', compressible: !0 },
    'application/vnd.oipf.dae.xhtml+xml': { source: 'iana', compressible: !0 },
    'application/vnd.oipf.mippvcontrolmessage+xml': { source: 'iana', compressible: !0 },
    'application/vnd.oipf.pae.gem': { source: 'iana' },
    'application/vnd.oipf.spdiscovery+xml': { source: 'iana', compressible: !0 },
    'application/vnd.oipf.spdlist+xml': { source: 'iana', compressible: !0 },
    'application/vnd.oipf.ueprofile+xml': { source: 'iana', compressible: !0 },
    'application/vnd.oipf.userprofile+xml': { source: 'iana', compressible: !0 },
    'application/vnd.olpc-sugar': { source: 'iana', extensions: ['xo'] },
    'application/vnd.oma-scws-config': { source: 'iana' },
    'application/vnd.oma-scws-http-request': { source: 'iana' },
    'application/vnd.oma-scws-http-response': { source: 'iana' },
    'application/vnd.oma.bcast.associated-procedure-parameter+xml': {
      source: 'iana',
      compressible: !0,
    },
    'application/vnd.oma.bcast.drm-trigger+xml': { source: 'iana', compressible: !0 },
    'application/vnd.oma.bcast.imd+xml': { source: 'iana', compressible: !0 },
    'application/vnd.oma.bcast.ltkm': { source: 'iana' },
    'application/vnd.oma.bcast.notification+xml': { source: 'iana', compressible: !0 },
    'application/vnd.oma.bcast.provisioningtrigger': { source: 'iana' },
    'application/vnd.oma.bcast.sgboot': { source: 'iana' },
    'application/vnd.oma.bcast.sgdd+xml': { source: 'iana', compressible: !0 },
    'application/vnd.oma.bcast.sgdu': { source: 'iana' },
    'application/vnd.oma.bcast.simple-symbol-container': { source: 'iana' },
    'application/vnd.oma.bcast.smartcard-trigger+xml': { source: 'iana', compressible: !0 },
    'application/vnd.oma.bcast.sprov+xml': { source: 'iana', compressible: !0 },
    'application/vnd.oma.bcast.stkm': { source: 'iana' },
    'application/vnd.oma.cab-address-book+xml': { source: 'iana', compressible: !0 },
    'application/vnd.oma.cab-feature-handler+xml': { source: 'iana', compressible: !0 },
    'application/vnd.oma.cab-pcc+xml': { source: 'iana', compressible: !0 },
    'application/vnd.oma.cab-subs-invite+xml': { source: 'iana', compressible: !0 },
    'application/vnd.oma.cab-user-prefs+xml': { source: 'iana', compressible: !0 },
    'application/vnd.oma.dcd': { source: 'iana' },
    'application/vnd.oma.dcdc': { source: 'iana' },
    'application/vnd.oma.dd2+xml': { source: 'iana', compressible: !0, extensions: ['dd2'] },
    'application/vnd.oma.drm.risd+xml': { source: 'iana', compressible: !0 },
    'application/vnd.oma.group-usage-list+xml': { source: 'iana', compressible: !0 },
    'application/vnd.oma.lwm2m+cbor': { source: 'iana' },
    'application/vnd.oma.lwm2m+json': { source: 'iana', compressible: !0 },
    'application/vnd.oma.lwm2m+tlv': { source: 'iana' },
    'application/vnd.oma.pal+xml': { source: 'iana', compressible: !0 },
    'application/vnd.oma.poc.detailed-progress-report+xml': { source: 'iana', compressible: !0 },
    'application/vnd.oma.poc.final-report+xml': { source: 'iana', compressible: !0 },
    'application/vnd.oma.poc.groups+xml': { source: 'iana', compressible: !0 },
    'application/vnd.oma.poc.invocation-descriptor+xml': { source: 'iana', compressible: !0 },
    'application/vnd.oma.poc.optimized-progress-report+xml': { source: 'iana', compressible: !0 },
    'application/vnd.oma.push': { source: 'iana' },
    'application/vnd.oma.scidm.messages+xml': { source: 'iana', compressible: !0 },
    'application/vnd.oma.xcap-directory+xml': { source: 'iana', compressible: !0 },
    'application/vnd.omads-email+xml': { source: 'iana', charset: 'UTF-8', compressible: !0 },
    'application/vnd.omads-file+xml': { source: 'iana', charset: 'UTF-8', compressible: !0 },
    'application/vnd.omads-folder+xml': { source: 'iana', charset: 'UTF-8', compressible: !0 },
    'application/vnd.omaloc-supl-init': { source: 'iana' },
    'application/vnd.onepager': { source: 'iana' },
    'application/vnd.onepagertamp': { source: 'iana' },
    'application/vnd.onepagertamx': { source: 'iana' },
    'application/vnd.onepagertat': { source: 'iana' },
    'application/vnd.onepagertatp': { source: 'iana' },
    'application/vnd.onepagertatx': { source: 'iana' },
    'application/vnd.openblox.game+xml': { source: 'iana', compressible: !0, extensions: ['obgx'] },
    'application/vnd.openblox.game-binary': { source: 'iana' },
    'application/vnd.openeye.oeb': { source: 'iana' },
    'application/vnd.openofficeorg.extension': { source: 'apache', extensions: ['oxt'] },
    'application/vnd.openstreetmap.data+xml': {
      source: 'iana',
      compressible: !0,
      extensions: ['osm'],
    },
    'application/vnd.opentimestamps.ots': { source: 'iana' },
    'application/vnd.openxmlformats-officedocument.custom-properties+xml': {
      source: 'iana',
      compressible: !0,
    },
    'application/vnd.openxmlformats-officedocument.customxmlproperties+xml': {
      source: 'iana',
      compressible: !0,
    },
    'application/vnd.openxmlformats-officedocument.drawing+xml': {
      source: 'iana',
      compressible: !0,
    },
    'application/vnd.openxmlformats-officedocument.drawingml.chart+xml': {
      source: 'iana',
      compressible: !0,
    },
    'application/vnd.openxmlformats-officedocument.drawingml.chartshapes+xml': {
      source: 'iana',
      compressible: !0,
    },
    'application/vnd.openxmlformats-officedocument.drawingml.diagramcolors+xml': {
      source: 'iana',
      compressible: !0,
    },
    'application/vnd.openxmlformats-officedocument.drawingml.diagramdata+xml': {
      source: 'iana',
      compressible: !0,
    },
    'application/vnd.openxmlformats-officedocument.drawingml.diagramlayout+xml': {
      source: 'iana',
      compressible: !0,
    },
    'application/vnd.openxmlformats-officedocument.drawingml.diagramstyle+xml': {
      source: 'iana',
      compressible: !0,
    },
    'application/vnd.openxmlformats-officedocument.extended-properties+xml': {
      source: 'iana',
      compressible: !0,
    },
    'application/vnd.openxmlformats-officedocument.presentationml.commentauthors+xml': {
      source: 'iana',
      compressible: !0,
    },
    'application/vnd.openxmlformats-officedocument.presentationml.comments+xml': {
      source: 'iana',
      compressible: !0,
    },
    'application/vnd.openxmlformats-officedocument.presentationml.handoutmaster+xml': {
      source: 'iana',
      compressible: !0,
    },
    'application/vnd.openxmlformats-officedocument.presentationml.notesmaster+xml': {
      source: 'iana',
      compressible: !0,
    },
    'application/vnd.openxmlformats-officedocument.presentationml.notesslide+xml': {
      source: 'iana',
      compressible: !0,
    },
    'application/vnd.openxmlformats-officedocument.presentationml.presentation': {
      source: 'iana',
      compressible: !1,
      extensions: ['pptx'],
    },
    'application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml': {
      source: 'iana',
      compressible: !0,
    },
    'application/vnd.openxmlformats-officedocument.presentationml.presprops+xml': {
      source: 'iana',
      compressible: !0,
    },
    'application/vnd.openxmlformats-officedocument.presentationml.slide': {
      source: 'iana',
      extensions: ['sldx'],
    },
    'application/vnd.openxmlformats-officedocument.presentationml.slide+xml': {
      source: 'iana',
      compressible: !0,
    },
    'application/vnd.openxmlformats-officedocument.presentationml.slidelayout+xml': {
      source: 'iana',
      compressible: !0,
    },
    'application/vnd.openxmlformats-officedocument.presentationml.slidemaster+xml': {
      source: 'iana',
      compressible: !0,
    },
    'application/vnd.openxmlformats-officedocument.presentationml.slideshow': {
      source: 'iana',
      extensions: ['ppsx'],
    },
    'application/vnd.openxmlformats-officedocument.presentationml.slideshow.main+xml': {
      source: 'iana',
      compressible: !0,
    },
    'application/vnd.openxmlformats-officedocument.presentationml.slideupdateinfo+xml': {
      source: 'iana',
      compressible: !0,
    },
    'application/vnd.openxmlformats-officedocument.presentationml.tablestyles+xml': {
      source: 'iana',
      compressible: !0,
    },
    'application/vnd.openxmlformats-officedocument.presentationml.tags+xml': {
      source: 'iana',
      compressible: !0,
    },
    'application/vnd.openxmlformats-officedocument.presentationml.template': {
      source: 'iana',
      extensions: ['potx'],
    },
    'application/vnd.openxmlformats-officedocument.presentationml.template.main+xml': {
      source: 'iana',
      compressible: !0,
    },
    'application/vnd.openxmlformats-officedocument.presentationml.viewprops+xml': {
      source: 'iana',
      compressible: !0,
    },
    'application/vnd.openxmlformats-officedocument.spreadsheetml.calcchain+xml': {
      source: 'iana',
      compressible: !0,
    },
    'application/vnd.openxmlformats-officedocument.spreadsheetml.chartsheet+xml': {
      source: 'iana',
      compressible: !0,
    },
    'application/vnd.openxmlformats-officedocument.spreadsheetml.comments+xml': {
      source: 'iana',
      compressible: !0,
    },
    'application/vnd.openxmlformats-officedocument.spreadsheetml.connections+xml': {
      source: 'iana',
      compressible: !0,
    },
    'application/vnd.openxmlformats-officedocument.spreadsheetml.dialogsheet+xml': {
      source: 'iana',
      compressible: !0,
    },
    'application/vnd.openxmlformats-officedocument.spreadsheetml.externallink+xml': {
      source: 'iana',
      compressible: !0,
    },
    'application/vnd.openxmlformats-officedocument.spreadsheetml.pivotcachedefinition+xml': {
      source: 'iana',
      compressible: !0,
    },
    'application/vnd.openxmlformats-officedocument.spreadsheetml.pivotcacherecords+xml': {
      source: 'iana',
      compressible: !0,
    },
    'application/vnd.openxmlformats-officedocument.spreadsheetml.pivottable+xml': {
      source: 'iana',
      compressible: !0,
    },
    'application/vnd.openxmlformats-officedocument.spreadsheetml.querytable+xml': {
      source: 'iana',
      compressible: !0,
    },
    'application/vnd.openxmlformats-officedocument.spreadsheetml.revisionheaders+xml': {
      source: 'iana',
      compressible: !0,
    },
    'application/vnd.openxmlformats-officedocument.spreadsheetml.revisionlog+xml': {
      source: 'iana',
      compressible: !0,
    },
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sharedstrings+xml': {
      source: 'iana',
      compressible: !0,
    },
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': {
      source: 'iana',
      compressible: !1,
      extensions: ['xlsx'],
    },
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml': {
      source: 'iana',
      compressible: !0,
    },
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheetmetadata+xml': {
      source: 'iana',
      compressible: !0,
    },
    'application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml': {
      source: 'iana',
      compressible: !0,
    },
    'application/vnd.openxmlformats-officedocument.spreadsheetml.table+xml': {
      source: 'iana',
      compressible: !0,
    },
    'application/vnd.openxmlformats-officedocument.spreadsheetml.tablesinglecells+xml': {
      source: 'iana',
      compressible: !0,
    },
    'application/vnd.openxmlformats-officedocument.spreadsheetml.template': {
      source: 'iana',
      extensions: ['xltx'],
    },
    'application/vnd.openxmlformats-officedocument.spreadsheetml.template.main+xml': {
      source: 'iana',
      compressible: !0,
    },
    'application/vnd.openxmlformats-officedocument.spreadsheetml.usernames+xml': {
      source: 'iana',
      compressible: !0,
    },
    'application/vnd.openxmlformats-officedocument.spreadsheetml.volatiledependencies+xml': {
      source: 'iana',
      compressible: !0,
    },
    'application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml': {
      source: 'iana',
      compressible: !0,
    },
    'application/vnd.openxmlformats-officedocument.theme+xml': { source: 'iana', compressible: !0 },
    'application/vnd.openxmlformats-officedocument.themeoverride+xml': {
      source: 'iana',
      compressible: !0,
    },
    'application/vnd.openxmlformats-officedocument.vmldrawing': { source: 'iana' },
    'application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml': {
      source: 'iana',
      compressible: !0,
    },
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document': {
      source: 'iana',
      compressible: !1,
      extensions: ['docx'],
    },
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document.glossary+xml': {
      source: 'iana',
      compressible: !0,
    },
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml': {
      source: 'iana',
      compressible: !0,
    },
    'application/vnd.openxmlformats-officedocument.wordprocessingml.endnotes+xml': {
      source: 'iana',
      compressible: !0,
    },
    'application/vnd.openxmlformats-officedocument.wordprocessingml.fonttable+xml': {
      source: 'iana',
      compressible: !0,
    },
    'application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml': {
      source: 'iana',
      compressible: !0,
    },
    'application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml': {
      source: 'iana',
      compressible: !0,
    },
    'application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml': {
      source: 'iana',
      compressible: !0,
    },
    'application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml': {
      source: 'iana',
      compressible: !0,
    },
    'application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml': {
      source: 'iana',
      compressible: !0,
    },
    'application/vnd.openxmlformats-officedocument.wordprocessingml.template': {
      source: 'iana',
      extensions: ['dotx'],
    },
    'application/vnd.openxmlformats-officedocument.wordprocessingml.template.main+xml': {
      source: 'iana',
      compressible: !0,
    },
    'application/vnd.openxmlformats-officedocument.wordprocessingml.websettings+xml': {
      source: 'iana',
      compressible: !0,
    },
    'application/vnd.openxmlformats-package.core-properties+xml': {
      source: 'iana',
      compressible: !0,
    },
    'application/vnd.openxmlformats-package.digital-signature-xmlsignature+xml': {
      source: 'iana',
      compressible: !0,
    },
    'application/vnd.openxmlformats-package.relationships+xml': {
      source: 'iana',
      compressible: !0,
    },
    'application/vnd.oracle.resource+json': { source: 'iana', compressible: !0 },
    'application/vnd.orange.indata': { source: 'iana' },
    'application/vnd.osa.netdeploy': { source: 'iana' },
    'application/vnd.osgeo.mapguide.package': { source: 'iana', extensions: ['mgp'] },
    'application/vnd.osgi.bundle': { source: 'iana' },
    'application/vnd.osgi.dp': { source: 'iana', extensions: ['dp'] },
    'application/vnd.osgi.subsystem': { source: 'iana', extensions: ['esa'] },
    'application/vnd.otps.ct-kip+xml': { source: 'iana', compressible: !0 },
    'application/vnd.oxli.countgraph': { source: 'iana' },
    'application/vnd.pagerduty+json': { source: 'iana', compressible: !0 },
    'application/vnd.palm': { source: 'iana', extensions: ['pdb', 'pqa', 'oprc'] },
    'application/vnd.panoply': { source: 'iana' },
    'application/vnd.paos.xml': { source: 'iana' },
    'application/vnd.patentdive': { source: 'iana' },
    'application/vnd.patientecommsdoc': { source: 'iana' },
    'application/vnd.pawaafile': { source: 'iana', extensions: ['paw'] },
    'application/vnd.pcos': { source: 'iana' },
    'application/vnd.pg.format': { source: 'iana', extensions: ['str'] },
    'application/vnd.pg.osasli': { source: 'iana', extensions: ['ei6'] },
    'application/vnd.piaccess.application-licence': { source: 'iana' },
    'application/vnd.picsel': { source: 'iana', extensions: ['efif'] },
    'application/vnd.pmi.widget': { source: 'iana', extensions: ['wg'] },
    'application/vnd.poc.group-advertisement+xml': { source: 'iana', compressible: !0 },
    'application/vnd.pocketlearn': { source: 'iana', extensions: ['plf'] },
    'application/vnd.powerbuilder6': { source: 'iana', extensions: ['pbd'] },
    'application/vnd.powerbuilder6-s': { source: 'iana' },
    'application/vnd.powerbuilder7': { source: 'iana' },
    'application/vnd.powerbuilder7-s': { source: 'iana' },
    'application/vnd.powerbuilder75': { source: 'iana' },
    'application/vnd.powerbuilder75-s': { source: 'iana' },
    'application/vnd.preminet': { source: 'iana' },
    'application/vnd.previewsystems.box': { source: 'iana', extensions: ['box'] },
    'application/vnd.proteus.magazine': { source: 'iana', extensions: ['mgz'] },
    'application/vnd.psfs': { source: 'iana' },
    'application/vnd.publishare-delta-tree': { source: 'iana', extensions: ['qps'] },
    'application/vnd.pvi.ptid1': { source: 'iana', extensions: ['ptid'] },
    'application/vnd.pwg-multiplexed': { source: 'iana' },
    'application/vnd.pwg-xhtml-print+xml': { source: 'iana', compressible: !0 },
    'application/vnd.qualcomm.brew-app-res': { source: 'iana' },
    'application/vnd.quarantainenet': { source: 'iana' },
    'application/vnd.quark.quarkxpress': {
      source: 'iana',
      extensions: ['qxd', 'qxt', 'qwd', 'qwt', 'qxl', 'qxb'],
    },
    'application/vnd.quobject-quoxdocument': { source: 'iana' },
    'application/vnd.radisys.moml+xml': { source: 'iana', compressible: !0 },
    'application/vnd.radisys.msml+xml': { source: 'iana', compressible: !0 },
    'application/vnd.radisys.msml-audit+xml': { source: 'iana', compressible: !0 },
    'application/vnd.radisys.msml-audit-conf+xml': { source: 'iana', compressible: !0 },
    'application/vnd.radisys.msml-audit-conn+xml': { source: 'iana', compressible: !0 },
    'application/vnd.radisys.msml-audit-dialog+xml': { source: 'iana', compressible: !0 },
    'application/vnd.radisys.msml-audit-stream+xml': { source: 'iana', compressible: !0 },
    'application/vnd.radisys.msml-conf+xml': { source: 'iana', compressible: !0 },
    'application/vnd.radisys.msml-dialog+xml': { source: 'iana', compressible: !0 },
    'application/vnd.radisys.msml-dialog-base+xml': { source: 'iana', compressible: !0 },
    'application/vnd.radisys.msml-dialog-fax-detect+xml': { source: 'iana', compressible: !0 },
    'application/vnd.radisys.msml-dialog-fax-sendrecv+xml': { source: 'iana', compressible: !0 },
    'application/vnd.radisys.msml-dialog-group+xml': { source: 'iana', compressible: !0 },
    'application/vnd.radisys.msml-dialog-speech+xml': { source: 'iana', compressible: !0 },
    'application/vnd.radisys.msml-dialog-transform+xml': { source: 'iana', compressible: !0 },
    'application/vnd.rainstor.data': { source: 'iana' },
    'application/vnd.rapid': { source: 'iana' },
    'application/vnd.rar': { source: 'iana', extensions: ['rar'] },
    'application/vnd.realvnc.bed': { source: 'iana', extensions: ['bed'] },
    'application/vnd.recordare.musicxml': { source: 'iana', extensions: ['mxl'] },
    'application/vnd.recordare.musicxml+xml': {
      source: 'iana',
      compressible: !0,
      extensions: ['musicxml'],
    },
    'application/vnd.renlearn.rlprint': { source: 'iana' },
    'application/vnd.resilient.logic': { source: 'iana' },
    'application/vnd.restful+json': { source: 'iana', compressible: !0 },
    'application/vnd.rig.cryptonote': { source: 'iana', extensions: ['cryptonote'] },
    'application/vnd.rim.cod': { source: 'apache', extensions: ['cod'] },
    'application/vnd.rn-realmedia': { source: 'apache', extensions: ['rm'] },
    'application/vnd.rn-realmedia-vbr': { source: 'apache', extensions: ['rmvb'] },
    'application/vnd.route66.link66+xml': {
      source: 'iana',
      compressible: !0,
      extensions: ['link66'],
    },
    'application/vnd.rs-274x': { source: 'iana' },
    'application/vnd.ruckus.download': { source: 'iana' },
    'application/vnd.s3sms': { source: 'iana' },
    'application/vnd.sailingtracker.track': { source: 'iana', extensions: ['st'] },
    'application/vnd.sar': { source: 'iana' },
    'application/vnd.sbm.cid': { source: 'iana' },
    'application/vnd.sbm.mid2': { source: 'iana' },
    'application/vnd.scribus': { source: 'iana' },
    'application/vnd.sealed.3df': { source: 'iana' },
    'application/vnd.sealed.csf': { source: 'iana' },
    'application/vnd.sealed.doc': { source: 'iana' },
    'application/vnd.sealed.eml': { source: 'iana' },
    'application/vnd.sealed.mht': { source: 'iana' },
    'application/vnd.sealed.net': { source: 'iana' },
    'application/vnd.sealed.ppt': { source: 'iana' },
    'application/vnd.sealed.tiff': { source: 'iana' },
    'application/vnd.sealed.xls': { source: 'iana' },
    'application/vnd.sealedmedia.softseal.html': { source: 'iana' },
    'application/vnd.sealedmedia.softseal.pdf': { source: 'iana' },
    'application/vnd.seemail': { source: 'iana', extensions: ['see'] },
    'application/vnd.seis+json': { source: 'iana', compressible: !0 },
    'application/vnd.sema': { source: 'iana', extensions: ['sema'] },
    'application/vnd.semd': { source: 'iana', extensions: ['semd'] },
    'application/vnd.semf': { source: 'iana', extensions: ['semf'] },
    'application/vnd.shade-save-file': { source: 'iana' },
    'application/vnd.shana.informed.formdata': { source: 'iana', extensions: ['ifm'] },
    'application/vnd.shana.informed.formtemplate': { source: 'iana', extensions: ['itp'] },
    'application/vnd.shana.informed.interchange': { source: 'iana', extensions: ['iif'] },
    'application/vnd.shana.informed.package': { source: 'iana', extensions: ['ipk'] },
    'application/vnd.shootproof+json': { source: 'iana', compressible: !0 },
    'application/vnd.shopkick+json': { source: 'iana', compressible: !0 },
    'application/vnd.shp': { source: 'iana' },
    'application/vnd.shx': { source: 'iana' },
    'application/vnd.sigrok.session': { source: 'iana' },
    'application/vnd.simtech-mindmapper': { source: 'iana', extensions: ['twd', 'twds'] },
    'application/vnd.siren+json': { source: 'iana', compressible: !0 },
    'application/vnd.smaf': { source: 'iana', extensions: ['mmf'] },
    'application/vnd.smart.notebook': { source: 'iana' },
    'application/vnd.smart.teacher': { source: 'iana', extensions: ['teacher'] },
    'application/vnd.snesdev-page-table': { source: 'iana' },
    'application/vnd.software602.filler.form+xml': {
      source: 'iana',
      compressible: !0,
      extensions: ['fo'],
    },
    'application/vnd.software602.filler.form-xml-zip': { source: 'iana' },
    'application/vnd.solent.sdkm+xml': {
      source: 'iana',
      compressible: !0,
      extensions: ['sdkm', 'sdkd'],
    },
    'application/vnd.spotfire.dxp': { source: 'iana', extensions: ['dxp'] },
    'application/vnd.spotfire.sfs': { source: 'iana', extensions: ['sfs'] },
    'application/vnd.sqlite3': { source: 'iana' },
    'application/vnd.sss-cod': { source: 'iana' },
    'application/vnd.sss-dtf': { source: 'iana' },
    'application/vnd.sss-ntf': { source: 'iana' },
    'application/vnd.stardivision.calc': { source: 'apache', extensions: ['sdc'] },
    'application/vnd.stardivision.draw': { source: 'apache', extensions: ['sda'] },
    'application/vnd.stardivision.impress': { source: 'apache', extensions: ['sdd'] },
    'application/vnd.stardivision.math': { source: 'apache', extensions: ['smf'] },
    'application/vnd.stardivision.writer': { source: 'apache', extensions: ['sdw', 'vor'] },
    'application/vnd.stardivision.writer-global': { source: 'apache', extensions: ['sgl'] },
    'application/vnd.stepmania.package': { source: 'iana', extensions: ['smzip'] },
    'application/vnd.stepmania.stepchart': { source: 'iana', extensions: ['sm'] },
    'application/vnd.street-stream': { source: 'iana' },
    'application/vnd.sun.wadl+xml': { source: 'iana', compressible: !0, extensions: ['wadl'] },
    'application/vnd.sun.xml.calc': { source: 'apache', extensions: ['sxc'] },
    'application/vnd.sun.xml.calc.template': { source: 'apache', extensions: ['stc'] },
    'application/vnd.sun.xml.draw': { source: 'apache', extensions: ['sxd'] },
    'application/vnd.sun.xml.draw.template': { source: 'apache', extensions: ['std'] },
    'application/vnd.sun.xml.impress': { source: 'apache', extensions: ['sxi'] },
    'application/vnd.sun.xml.impress.template': { source: 'apache', extensions: ['sti'] },
    'application/vnd.sun.xml.math': { source: 'apache', extensions: ['sxm'] },
    'application/vnd.sun.xml.writer': { source: 'apache', extensions: ['sxw'] },
    'application/vnd.sun.xml.writer.global': { source: 'apache', extensions: ['sxg'] },
    'application/vnd.sun.xml.writer.template': { source: 'apache', extensions: ['stw'] },
    'application/vnd.sus-calendar': { source: 'iana', extensions: ['sus', 'susp'] },
    'application/vnd.svd': { source: 'iana', extensions: ['svd'] },
    'application/vnd.swiftview-ics': { source: 'iana' },
    'application/vnd.sycle+xml': { source: 'iana', compressible: !0 },
    'application/vnd.syft+json': { source: 'iana', compressible: !0 },
    'application/vnd.symbian.install': { source: 'apache', extensions: ['sis', 'sisx'] },
    'application/vnd.syncml+xml': {
      source: 'iana',
      charset: 'UTF-8',
      compressible: !0,
      extensions: ['xsm'],
    },
    'application/vnd.syncml.dm+wbxml': { source: 'iana', charset: 'UTF-8', extensions: ['bdm'] },
    'application/vnd.syncml.dm+xml': {
      source: 'iana',
      charset: 'UTF-8',
      compressible: !0,
      extensions: ['xdm'],
    },
    'application/vnd.syncml.dm.notification': { source: 'iana' },
    'application/vnd.syncml.dmddf+wbxml': { source: 'iana' },
    'application/vnd.syncml.dmddf+xml': {
      source: 'iana',
      charset: 'UTF-8',
      compressible: !0,
      extensions: ['ddf'],
    },
    'application/vnd.syncml.dmtnds+wbxml': { source: 'iana' },
    'application/vnd.syncml.dmtnds+xml': { source: 'iana', charset: 'UTF-8', compressible: !0 },
    'application/vnd.syncml.ds.notification': { source: 'iana' },
    'application/vnd.tableschema+json': { source: 'iana', compressible: !0 },
    'application/vnd.tao.intent-module-archive': { source: 'iana', extensions: ['tao'] },
    'application/vnd.tcpdump.pcap': { source: 'iana', extensions: ['pcap', 'cap', 'dmp'] },
    'application/vnd.think-cell.ppttc+json': { source: 'iana', compressible: !0 },
    'application/vnd.tmd.mediaflex.api+xml': { source: 'iana', compressible: !0 },
    'application/vnd.tml': { source: 'iana' },
    'application/vnd.tmobile-livetv': { source: 'iana', extensions: ['tmo'] },
    'application/vnd.tri.onesource': { source: 'iana' },
    'application/vnd.trid.tpt': { source: 'iana', extensions: ['tpt'] },
    'application/vnd.triscape.mxs': { source: 'iana', extensions: ['mxs'] },
    'application/vnd.trueapp': { source: 'iana', extensions: ['tra'] },
    'application/vnd.truedoc': { source: 'iana' },
    'application/vnd.ubisoft.webplayer': { source: 'iana' },
    'application/vnd.ufdl': { source: 'iana', extensions: ['ufd', 'ufdl'] },
    'application/vnd.uiq.theme': { source: 'iana', extensions: ['utz'] },
    'application/vnd.umajin': { source: 'iana', extensions: ['umj'] },
    'application/vnd.unity': { source: 'iana', extensions: ['unityweb'] },
    'application/vnd.uoml+xml': { source: 'iana', compressible: !0, extensions: ['uoml'] },
    'application/vnd.uplanet.alert': { source: 'iana' },
    'application/vnd.uplanet.alert-wbxml': { source: 'iana' },
    'application/vnd.uplanet.bearer-choice': { source: 'iana' },
    'application/vnd.uplanet.bearer-choice-wbxml': { source: 'iana' },
    'application/vnd.uplanet.cacheop': { source: 'iana' },
    'application/vnd.uplanet.cacheop-wbxml': { source: 'iana' },
    'application/vnd.uplanet.channel': { source: 'iana' },
    'application/vnd.uplanet.channel-wbxml': { source: 'iana' },
    'application/vnd.uplanet.list': { source: 'iana' },
    'application/vnd.uplanet.list-wbxml': { source: 'iana' },
    'application/vnd.uplanet.listcmd': { source: 'iana' },
    'application/vnd.uplanet.listcmd-wbxml': { source: 'iana' },
    'application/vnd.uplanet.signal': { source: 'iana' },
    'application/vnd.uri-map': { source: 'iana' },
    'application/vnd.valve.source.material': { source: 'iana' },
    'application/vnd.vcx': { source: 'iana', extensions: ['vcx'] },
    'application/vnd.vd-study': { source: 'iana' },
    'application/vnd.vectorworks': { source: 'iana' },
    'application/vnd.vel+json': { source: 'iana', compressible: !0 },
    'application/vnd.verimatrix.vcas': { source: 'iana' },
    'application/vnd.veritone.aion+json': { source: 'iana', compressible: !0 },
    'application/vnd.veryant.thin': { source: 'iana' },
    'application/vnd.ves.encrypted': { source: 'iana' },
    'application/vnd.vidsoft.vidconference': { source: 'iana' },
    'application/vnd.visio': { source: 'iana', extensions: ['vsd', 'vst', 'vss', 'vsw'] },
    'application/vnd.visionary': { source: 'iana', extensions: ['vis'] },
    'application/vnd.vividence.scriptfile': { source: 'iana' },
    'application/vnd.vsf': { source: 'iana', extensions: ['vsf'] },
    'application/vnd.wap.sic': { source: 'iana' },
    'application/vnd.wap.slc': { source: 'iana' },
    'application/vnd.wap.wbxml': { source: 'iana', charset: 'UTF-8', extensions: ['wbxml'] },
    'application/vnd.wap.wmlc': { source: 'iana', extensions: ['wmlc'] },
    'application/vnd.wap.wmlscriptc': { source: 'iana', extensions: ['wmlsc'] },
    'application/vnd.webturbo': { source: 'iana', extensions: ['wtb'] },
    'application/vnd.wfa.dpp': { source: 'iana' },
    'application/vnd.wfa.p2p': { source: 'iana' },
    'application/vnd.wfa.wsc': { source: 'iana' },
    'application/vnd.windows.devicepairing': { source: 'iana' },
    'application/vnd.wmc': { source: 'iana' },
    'application/vnd.wmf.bootstrap': { source: 'iana' },
    'application/vnd.wolfram.mathematica': { source: 'iana' },
    'application/vnd.wolfram.mathematica.package': { source: 'iana' },
    'application/vnd.wolfram.player': { source: 'iana', extensions: ['nbp'] },
    'application/vnd.wordperfect': { source: 'iana', extensions: ['wpd'] },
    'application/vnd.wqd': { source: 'iana', extensions: ['wqd'] },
    'application/vnd.wrq-hp3000-labelled': { source: 'iana' },
    'application/vnd.wt.stf': { source: 'iana', extensions: ['stf'] },
    'application/vnd.wv.csp+wbxml': { source: 'iana' },
    'application/vnd.wv.csp+xml': { source: 'iana', compressible: !0 },
    'application/vnd.wv.ssp+xml': { source: 'iana', compressible: !0 },
    'application/vnd.xacml+json': { source: 'iana', compressible: !0 },
    'application/vnd.xara': { source: 'iana', extensions: ['xar'] },
    'application/vnd.xfdl': { source: 'iana', extensions: ['xfdl'] },
    'application/vnd.xfdl.webform': { source: 'iana' },
    'application/vnd.xmi+xml': { source: 'iana', compressible: !0 },
    'application/vnd.xmpie.cpkg': { source: 'iana' },
    'application/vnd.xmpie.dpkg': { source: 'iana' },
    'application/vnd.xmpie.plan': { source: 'iana' },
    'application/vnd.xmpie.ppkg': { source: 'iana' },
    'application/vnd.xmpie.xlim': { source: 'iana' },
    'application/vnd.yamaha.hv-dic': { source: 'iana', extensions: ['hvd'] },
    'application/vnd.yamaha.hv-script': { source: 'iana', extensions: ['hvs'] },
    'application/vnd.yamaha.hv-voice': { source: 'iana', extensions: ['hvp'] },
    'application/vnd.yamaha.openscoreformat': { source: 'iana', extensions: ['osf'] },
    'application/vnd.yamaha.openscoreformat.osfpvg+xml': {
      source: 'iana',
      compressible: !0,
      extensions: ['osfpvg'],
    },
    'application/vnd.yamaha.remote-setup': { source: 'iana' },
    'application/vnd.yamaha.smaf-audio': { source: 'iana', extensions: ['saf'] },
    'application/vnd.yamaha.smaf-phrase': { source: 'iana', extensions: ['spf'] },
    'application/vnd.yamaha.through-ngn': { source: 'iana' },
    'application/vnd.yamaha.tunnel-udpencap': { source: 'iana' },
    'application/vnd.yaoweme': { source: 'iana' },
    'application/vnd.yellowriver-custom-menu': { source: 'iana', extensions: ['cmp'] },
    'application/vnd.youtube.yt': { source: 'iana' },
    'application/vnd.zul': { source: 'iana', extensions: ['zir', 'zirz'] },
    'application/vnd.zzazz.deck+xml': { source: 'iana', compressible: !0, extensions: ['zaz'] },
    'application/voicexml+xml': { source: 'iana', compressible: !0, extensions: ['vxml'] },
    'application/voucher-cms+json': { source: 'iana', compressible: !0 },
    'application/vq-rtcpxr': { source: 'iana' },
    'application/wasm': { source: 'iana', compressible: !0, extensions: ['wasm'] },
    'application/watcherinfo+xml': { source: 'iana', compressible: !0, extensions: ['wif'] },
    'application/webpush-options+json': { source: 'iana', compressible: !0 },
    'application/whoispp-query': { source: 'iana' },
    'application/whoispp-response': { source: 'iana' },
    'application/widget': { source: 'iana', extensions: ['wgt'] },
    'application/winhlp': { source: 'apache', extensions: ['hlp'] },
    'application/wita': { source: 'iana' },
    'application/wordperfect5.1': { source: 'iana' },
    'application/wsdl+xml': { source: 'iana', compressible: !0, extensions: ['wsdl'] },
    'application/wspolicy+xml': { source: 'iana', compressible: !0, extensions: ['wspolicy'] },
    'application/x-7z-compressed': { source: 'apache', compressible: !1, extensions: ['7z'] },
    'application/x-abiword': { source: 'apache', extensions: ['abw'] },
    'application/x-ace-compressed': { source: 'apache', extensions: ['ace'] },
    'application/x-amf': { source: 'apache' },
    'application/x-apple-diskimage': { source: 'apache', extensions: ['dmg'] },
    'application/x-arj': { compressible: !1, extensions: ['arj'] },
    'application/x-authorware-bin': { source: 'apache', extensions: ['aab', 'x32', 'u32', 'vox'] },
    'application/x-authorware-map': { source: 'apache', extensions: ['aam'] },
    'application/x-authorware-seg': { source: 'apache', extensions: ['aas'] },
    'application/x-bcpio': { source: 'apache', extensions: ['bcpio'] },
    'application/x-bdoc': { compressible: !1, extensions: ['bdoc'] },
    'application/x-bittorrent': { source: 'apache', extensions: ['torrent'] },
    'application/x-blorb': { source: 'apache', extensions: ['blb', 'blorb'] },
    'application/x-bzip': { source: 'apache', compressible: !1, extensions: ['bz'] },
    'application/x-bzip2': { source: 'apache', compressible: !1, extensions: ['bz2', 'boz'] },
    'application/x-cbr': { source: 'apache', extensions: ['cbr', 'cba', 'cbt', 'cbz', 'cb7'] },
    'application/x-cdlink': { source: 'apache', extensions: ['vcd'] },
    'application/x-cfs-compressed': { source: 'apache', extensions: ['cfs'] },
    'application/x-chat': { source: 'apache', extensions: ['chat'] },
    'application/x-chess-pgn': { source: 'apache', extensions: ['pgn'] },
    'application/x-chrome-extension': { extensions: ['crx'] },
    'application/x-cocoa': { source: 'nginx', extensions: ['cco'] },
    'application/x-compress': { source: 'apache' },
    'application/x-conference': { source: 'apache', extensions: ['nsc'] },
    'application/x-cpio': { source: 'apache', extensions: ['cpio'] },
    'application/x-csh': { source: 'apache', extensions: ['csh'] },
    'application/x-deb': { compressible: !1 },
    'application/x-debian-package': { source: 'apache', extensions: ['deb', 'udeb'] },
    'application/x-dgc-compressed': { source: 'apache', extensions: ['dgc'] },
    'application/x-director': {
      source: 'apache',
      extensions: ['dir', 'dcr', 'dxr', 'cst', 'cct', 'cxt', 'w3d', 'fgd', 'swa'],
    },
    'application/x-doom': { source: 'apache', extensions: ['wad'] },
    'application/x-dtbncx+xml': { source: 'apache', compressible: !0, extensions: ['ncx'] },
    'application/x-dtbook+xml': { source: 'apache', compressible: !0, extensions: ['dtb'] },
    'application/x-dtbresource+xml': { source: 'apache', compressible: !0, extensions: ['res'] },
    'application/x-dvi': { source: 'apache', compressible: !1, extensions: ['dvi'] },
    'application/x-envoy': { source: 'apache', extensions: ['evy'] },
    'application/x-eva': { source: 'apache', extensions: ['eva'] },
    'application/x-font-bdf': { source: 'apache', extensions: ['bdf'] },
    'application/x-font-dos': { source: 'apache' },
    'application/x-font-framemaker': { source: 'apache' },
    'application/x-font-ghostscript': { source: 'apache', extensions: ['gsf'] },
    'application/x-font-libgrx': { source: 'apache' },
    'application/x-font-linux-psf': { source: 'apache', extensions: ['psf'] },
    'application/x-font-pcf': { source: 'apache', extensions: ['pcf'] },
    'application/x-font-snf': { source: 'apache', extensions: ['snf'] },
    'application/x-font-speedo': { source: 'apache' },
    'application/x-font-sunos-news': { source: 'apache' },
    'application/x-font-type1': { source: 'apache', extensions: ['pfa', 'pfb', 'pfm', 'afm'] },
    'application/x-font-vfont': { source: 'apache' },
    'application/x-freearc': { source: 'apache', extensions: ['arc'] },
    'application/x-futuresplash': { source: 'apache', extensions: ['spl'] },
    'application/x-gca-compressed': { source: 'apache', extensions: ['gca'] },
    'application/x-glulx': { source: 'apache', extensions: ['ulx'] },
    'application/x-gnumeric': { source: 'apache', extensions: ['gnumeric'] },
    'application/x-gramps-xml': { source: 'apache', extensions: ['gramps'] },
    'application/x-gtar': { source: 'apache', extensions: ['gtar'] },
    'application/x-gzip': { source: 'apache' },
    'application/x-hdf': { source: 'apache', extensions: ['hdf'] },
    'application/x-httpd-php': { compressible: !0, extensions: ['php'] },
    'application/x-install-instructions': { source: 'apache', extensions: ['install'] },
    'application/x-iso9660-image': { source: 'apache', extensions: ['iso'] },
    'application/x-iwork-keynote-sffkey': { extensions: ['key'] },
    'application/x-iwork-numbers-sffnumbers': { extensions: ['numbers'] },
    'application/x-iwork-pages-sffpages': { extensions: ['pages'] },
    'application/x-java-archive-diff': { source: 'nginx', extensions: ['jardiff'] },
    'application/x-java-jnlp-file': { source: 'apache', compressible: !1, extensions: ['jnlp'] },
    'application/x-javascript': { compressible: !0 },
    'application/x-keepass2': { extensions: ['kdbx'] },
    'application/x-latex': { source: 'apache', compressible: !1, extensions: ['latex'] },
    'application/x-lua-bytecode': { extensions: ['luac'] },
    'application/x-lzh-compressed': { source: 'apache', extensions: ['lzh', 'lha'] },
    'application/x-makeself': { source: 'nginx', extensions: ['run'] },
    'application/x-mie': { source: 'apache', extensions: ['mie'] },
    'application/x-mobipocket-ebook': { source: 'apache', extensions: ['prc', 'mobi'] },
    'application/x-mpegurl': { compressible: !1 },
    'application/x-ms-application': { source: 'apache', extensions: ['application'] },
    'application/x-ms-shortcut': { source: 'apache', extensions: ['lnk'] },
    'application/x-ms-wmd': { source: 'apache', extensions: ['wmd'] },
    'application/x-ms-wmz': { source: 'apache', extensions: ['wmz'] },
    'application/x-ms-xbap': { source: 'apache', extensions: ['xbap'] },
    'application/x-msaccess': { source: 'apache', extensions: ['mdb'] },
    'application/x-msbinder': { source: 'apache', extensions: ['obd'] },
    'application/x-mscardfile': { source: 'apache', extensions: ['crd'] },
    'application/x-msclip': { source: 'apache', extensions: ['clp'] },
    'application/x-msdos-program': { extensions: ['exe'] },
    'application/x-msdownload': {
      source: 'apache',
      extensions: ['exe', 'dll', 'com', 'bat', 'msi'],
    },
    'application/x-msmediaview': { source: 'apache', extensions: ['mvb', 'm13', 'm14'] },
    'application/x-msmetafile': { source: 'apache', extensions: ['wmf', 'wmz', 'emf', 'emz'] },
    'application/x-msmoney': { source: 'apache', extensions: ['mny'] },
    'application/x-mspublisher': { source: 'apache', extensions: ['pub'] },
    'application/x-msschedule': { source: 'apache', extensions: ['scd'] },
    'application/x-msterminal': { source: 'apache', extensions: ['trm'] },
    'application/x-mswrite': { source: 'apache', extensions: ['wri'] },
    'application/x-netcdf': { source: 'apache', extensions: ['nc', 'cdf'] },
    'application/x-ns-proxy-autoconfig': { compressible: !0, extensions: ['pac'] },
    'application/x-nzb': { source: 'apache', extensions: ['nzb'] },
    'application/x-perl': { source: 'nginx', extensions: ['pl', 'pm'] },
    'application/x-pilot': { source: 'nginx', extensions: ['prc', 'pdb'] },
    'application/x-pkcs12': { source: 'apache', compressible: !1, extensions: ['p12', 'pfx'] },
    'application/x-pkcs7-certificates': { source: 'apache', extensions: ['p7b', 'spc'] },
    'application/x-pkcs7-certreqresp': { source: 'apache', extensions: ['p7r'] },
    'application/x-pki-message': { source: 'iana' },
    'application/x-rar-compressed': { source: 'apache', compressible: !1, extensions: ['rar'] },
    'application/x-redhat-package-manager': { source: 'nginx', extensions: ['rpm'] },
    'application/x-research-info-systems': { source: 'apache', extensions: ['ris'] },
    'application/x-sea': { source: 'nginx', extensions: ['sea'] },
    'application/x-sh': { source: 'apache', compressible: !0, extensions: ['sh'] },
    'application/x-shar': { source: 'apache', extensions: ['shar'] },
    'application/x-shockwave-flash': { source: 'apache', compressible: !1, extensions: ['swf'] },
    'application/x-silverlight-app': { source: 'apache', extensions: ['xap'] },
    'application/x-sql': { source: 'apache', extensions: ['sql'] },
    'application/x-stuffit': { source: 'apache', compressible: !1, extensions: ['sit'] },
    'application/x-stuffitx': { source: 'apache', extensions: ['sitx'] },
    'application/x-subrip': { source: 'apache', extensions: ['srt'] },
    'application/x-sv4cpio': { source: 'apache', extensions: ['sv4cpio'] },
    'application/x-sv4crc': { source: 'apache', extensions: ['sv4crc'] },
    'application/x-t3vm-image': { source: 'apache', extensions: ['t3'] },
    'application/x-tads': { source: 'apache', extensions: ['gam'] },
    'application/x-tar': { source: 'apache', compressible: !0, extensions: ['tar'] },
    'application/x-tcl': { source: 'apache', extensions: ['tcl', 'tk'] },
    'application/x-tex': { source: 'apache', extensions: ['tex'] },
    'application/x-tex-tfm': { source: 'apache', extensions: ['tfm'] },
    'application/x-texinfo': { source: 'apache', extensions: ['texinfo', 'texi'] },
    'application/x-tgif': { source: 'apache', extensions: ['obj'] },
    'application/x-ustar': { source: 'apache', extensions: ['ustar'] },
    'application/x-virtualbox-hdd': { compressible: !0, extensions: ['hdd'] },
    'application/x-virtualbox-ova': { compressible: !0, extensions: ['ova'] },
    'application/x-virtualbox-ovf': { compressible: !0, extensions: ['ovf'] },
    'application/x-virtualbox-vbox': { compressible: !0, extensions: ['vbox'] },
    'application/x-virtualbox-vbox-extpack': { compressible: !1, extensions: ['vbox-extpack'] },
    'application/x-virtualbox-vdi': { compressible: !0, extensions: ['vdi'] },
    'application/x-virtualbox-vhd': { compressible: !0, extensions: ['vhd'] },
    'application/x-virtualbox-vmdk': { compressible: !0, extensions: ['vmdk'] },
    'application/x-wais-source': { source: 'apache', extensions: ['src'] },
    'application/x-web-app-manifest+json': { compressible: !0, extensions: ['webapp'] },
    'application/x-www-form-urlencoded': { source: 'iana', compressible: !0 },
    'application/x-x509-ca-cert': { source: 'iana', extensions: ['der', 'crt', 'pem'] },
    'application/x-x509-ca-ra-cert': { source: 'iana' },
    'application/x-x509-next-ca-cert': { source: 'iana' },
    'application/x-xfig': { source: 'apache', extensions: ['fig'] },
    'application/x-xliff+xml': { source: 'apache', compressible: !0, extensions: ['xlf'] },
    'application/x-xpinstall': { source: 'apache', compressible: !1, extensions: ['xpi'] },
    'application/x-xz': { source: 'apache', extensions: ['xz'] },
    'application/x-zmachine': {
      source: 'apache',
      extensions: ['z1', 'z2', 'z3', 'z4', 'z5', 'z6', 'z7', 'z8'],
    },
    'application/x400-bp': { source: 'iana' },
    'application/xacml+xml': { source: 'iana', compressible: !0 },
    'application/xaml+xml': { source: 'apache', compressible: !0, extensions: ['xaml'] },
    'application/xcap-att+xml': { source: 'iana', compressible: !0, extensions: ['xav'] },
    'application/xcap-caps+xml': { source: 'iana', compressible: !0, extensions: ['xca'] },
    'application/xcap-diff+xml': { source: 'iana', compressible: !0, extensions: ['xdf'] },
    'application/xcap-el+xml': { source: 'iana', compressible: !0, extensions: ['xel'] },
    'application/xcap-error+xml': { source: 'iana', compressible: !0 },
    'application/xcap-ns+xml': { source: 'iana', compressible: !0, extensions: ['xns'] },
    'application/xcon-conference-info+xml': { source: 'iana', compressible: !0 },
    'application/xcon-conference-info-diff+xml': { source: 'iana', compressible: !0 },
    'application/xenc+xml': { source: 'iana', compressible: !0, extensions: ['xenc'] },
    'application/xhtml+xml': { source: 'iana', compressible: !0, extensions: ['xhtml', 'xht'] },
    'application/xhtml-voice+xml': { source: 'apache', compressible: !0 },
    'application/xliff+xml': { source: 'iana', compressible: !0, extensions: ['xlf'] },
    'application/xml': {
      source: 'iana',
      compressible: !0,
      extensions: ['xml', 'xsl', 'xsd', 'rng'],
    },
    'application/xml-dtd': { source: 'iana', compressible: !0, extensions: ['dtd'] },
    'application/xml-external-parsed-entity': { source: 'iana' },
    'application/xml-patch+xml': { source: 'iana', compressible: !0 },
    'application/xmpp+xml': { source: 'iana', compressible: !0 },
    'application/xop+xml': { source: 'iana', compressible: !0, extensions: ['xop'] },
    'application/xproc+xml': { source: 'apache', compressible: !0, extensions: ['xpl'] },
    'application/xslt+xml': { source: 'iana', compressible: !0, extensions: ['xsl', 'xslt'] },
    'application/xspf+xml': { source: 'apache', compressible: !0, extensions: ['xspf'] },
    'application/xv+xml': {
      source: 'iana',
      compressible: !0,
      extensions: ['mxml', 'xhvml', 'xvml', 'xvm'],
    },
    'application/yang': { source: 'iana', extensions: ['yang'] },
    'application/yang-data+json': { source: 'iana', compressible: !0 },
    'application/yang-data+xml': { source: 'iana', compressible: !0 },
    'application/yang-patch+json': { source: 'iana', compressible: !0 },
    'application/yang-patch+xml': { source: 'iana', compressible: !0 },
    'application/yin+xml': { source: 'iana', compressible: !0, extensions: ['yin'] },
    'application/zip': { source: 'iana', compressible: !1, extensions: ['zip'] },
    'application/zlib': { source: 'iana' },
    'application/zstd': { source: 'iana' },
    'audio/1d-interleaved-parityfec': { source: 'iana' },
    'audio/32kadpcm': { source: 'iana' },
    'audio/3gpp': { source: 'iana', compressible: !1, extensions: ['3gpp'] },
    'audio/3gpp2': { source: 'iana' },
    'audio/aac': { source: 'iana' },
    'audio/ac3': { source: 'iana' },
    'audio/adpcm': { source: 'apache', extensions: ['adp'] },
    'audio/amr': { source: 'iana', extensions: ['amr'] },
    'audio/amr-wb': { source: 'iana' },
    'audio/amr-wb+': { source: 'iana' },
    'audio/aptx': { source: 'iana' },
    'audio/asc': { source: 'iana' },
    'audio/atrac-advanced-lossless': { source: 'iana' },
    'audio/atrac-x': { source: 'iana' },
    'audio/atrac3': { source: 'iana' },
    'audio/basic': { source: 'iana', compressible: !1, extensions: ['au', 'snd'] },
    'audio/bv16': { source: 'iana' },
    'audio/bv32': { source: 'iana' },
    'audio/clearmode': { source: 'iana' },
    'audio/cn': { source: 'iana' },
    'audio/dat12': { source: 'iana' },
    'audio/dls': { source: 'iana' },
    'audio/dsr-es201108': { source: 'iana' },
    'audio/dsr-es202050': { source: 'iana' },
    'audio/dsr-es202211': { source: 'iana' },
    'audio/dsr-es202212': { source: 'iana' },
    'audio/dv': { source: 'iana' },
    'audio/dvi4': { source: 'iana' },
    'audio/eac3': { source: 'iana' },
    'audio/encaprtp': { source: 'iana' },
    'audio/evrc': { source: 'iana' },
    'audio/evrc-qcp': { source: 'iana' },
    'audio/evrc0': { source: 'iana' },
    'audio/evrc1': { source: 'iana' },
    'audio/evrcb': { source: 'iana' },
    'audio/evrcb0': { source: 'iana' },
    'audio/evrcb1': { source: 'iana' },
    'audio/evrcnw': { source: 'iana' },
    'audio/evrcnw0': { source: 'iana' },
    'audio/evrcnw1': { source: 'iana' },
    'audio/evrcwb': { source: 'iana' },
    'audio/evrcwb0': { source: 'iana' },
    'audio/evrcwb1': { source: 'iana' },
    'audio/evs': { source: 'iana' },
    'audio/flexfec': { source: 'iana' },
    'audio/fwdred': { source: 'iana' },
    'audio/g711-0': { source: 'iana' },
    'audio/g719': { source: 'iana' },
    'audio/g722': { source: 'iana' },
    'audio/g7221': { source: 'iana' },
    'audio/g723': { source: 'iana' },
    'audio/g726-16': { source: 'iana' },
    'audio/g726-24': { source: 'iana' },
    'audio/g726-32': { source: 'iana' },
    'audio/g726-40': { source: 'iana' },
    'audio/g728': { source: 'iana' },
    'audio/g729': { source: 'iana' },
    'audio/g7291': { source: 'iana' },
    'audio/g729d': { source: 'iana' },
    'audio/g729e': { source: 'iana' },
    'audio/gsm': { source: 'iana' },
    'audio/gsm-efr': { source: 'iana' },
    'audio/gsm-hr-08': { source: 'iana' },
    'audio/ilbc': { source: 'iana' },
    'audio/ip-mr_v2.5': { source: 'iana' },
    'audio/isac': { source: 'apache' },
    'audio/l16': { source: 'iana' },
    'audio/l20': { source: 'iana' },
    'audio/l24': { source: 'iana', compressible: !1 },
    'audio/l8': { source: 'iana' },
    'audio/lpc': { source: 'iana' },
    'audio/melp': { source: 'iana' },
    'audio/melp1200': { source: 'iana' },
    'audio/melp2400': { source: 'iana' },
    'audio/melp600': { source: 'iana' },
    'audio/mhas': { source: 'iana' },
    'audio/midi': { source: 'apache', extensions: ['mid', 'midi', 'kar', 'rmi'] },
    'audio/mobile-xmf': { source: 'iana', extensions: ['mxmf'] },
    'audio/mp3': { compressible: !1, extensions: ['mp3'] },
    'audio/mp4': { source: 'iana', compressible: !1, extensions: ['m4a', 'mp4a'] },
    'audio/mp4a-latm': { source: 'iana' },
    'audio/mpa': { source: 'iana' },
    'audio/mpa-robust': { source: 'iana' },
    'audio/mpeg': {
      source: 'iana',
      compressible: !1,
      extensions: ['mpga', 'mp2', 'mp2a', 'mp3', 'm2a', 'm3a'],
    },
    'audio/mpeg4-generic': { source: 'iana' },
    'audio/musepack': { source: 'apache' },
    'audio/ogg': { source: 'iana', compressible: !1, extensions: ['oga', 'ogg', 'spx', 'opus'] },
    'audio/opus': { source: 'iana' },
    'audio/parityfec': { source: 'iana' },
    'audio/pcma': { source: 'iana' },
    'audio/pcma-wb': { source: 'iana' },
    'audio/pcmu': { source: 'iana' },
    'audio/pcmu-wb': { source: 'iana' },
    'audio/prs.sid': { source: 'iana' },
    'audio/qcelp': { source: 'iana' },
    'audio/raptorfec': { source: 'iana' },
    'audio/red': { source: 'iana' },
    'audio/rtp-enc-aescm128': { source: 'iana' },
    'audio/rtp-midi': { source: 'iana' },
    'audio/rtploopback': { source: 'iana' },
    'audio/rtx': { source: 'iana' },
    'audio/s3m': { source: 'apache', extensions: ['s3m'] },
    'audio/scip': { source: 'iana' },
    'audio/silk': { source: 'apache', extensions: ['sil'] },
    'audio/smv': { source: 'iana' },
    'audio/smv-qcp': { source: 'iana' },
    'audio/smv0': { source: 'iana' },
    'audio/sofa': { source: 'iana' },
    'audio/sp-midi': { source: 'iana' },
    'audio/speex': { source: 'iana' },
    'audio/t140c': { source: 'iana' },
    'audio/t38': { source: 'iana' },
    'audio/telephone-event': { source: 'iana' },
    'audio/tetra_acelp': { source: 'iana' },
    'audio/tetra_acelp_bb': { source: 'iana' },
    'audio/tone': { source: 'iana' },
    'audio/tsvcis': { source: 'iana' },
    'audio/uemclip': { source: 'iana' },
    'audio/ulpfec': { source: 'iana' },
    'audio/usac': { source: 'iana' },
    'audio/vdvi': { source: 'iana' },
    'audio/vmr-wb': { source: 'iana' },
    'audio/vnd.3gpp.iufp': { source: 'iana' },
    'audio/vnd.4sb': { source: 'iana' },
    'audio/vnd.audiokoz': { source: 'iana' },
    'audio/vnd.celp': { source: 'iana' },
    'audio/vnd.cisco.nse': { source: 'iana' },
    'audio/vnd.cmles.radio-events': { source: 'iana' },
    'audio/vnd.cns.anp1': { source: 'iana' },
    'audio/vnd.cns.inf1': { source: 'iana' },
    'audio/vnd.dece.audio': { source: 'iana', extensions: ['uva', 'uvva'] },
    'audio/vnd.digital-winds': { source: 'iana', extensions: ['eol'] },
    'audio/vnd.dlna.adts': { source: 'iana' },
    'audio/vnd.dolby.heaac.1': { source: 'iana' },
    'audio/vnd.dolby.heaac.2': { source: 'iana' },
    'audio/vnd.dolby.mlp': { source: 'iana' },
    'audio/vnd.dolby.mps': { source: 'iana' },
    'audio/vnd.dolby.pl2': { source: 'iana' },
    'audio/vnd.dolby.pl2x': { source: 'iana' },
    'audio/vnd.dolby.pl2z': { source: 'iana' },
    'audio/vnd.dolby.pulse.1': { source: 'iana' },
    'audio/vnd.dra': { source: 'iana', extensions: ['dra'] },
    'audio/vnd.dts': { source: 'iana', extensions: ['dts'] },
    'audio/vnd.dts.hd': { source: 'iana', extensions: ['dtshd'] },
    'audio/vnd.dts.uhd': { source: 'iana' },
    'audio/vnd.dvb.file': { source: 'iana' },
    'audio/vnd.everad.plj': { source: 'iana' },
    'audio/vnd.hns.audio': { source: 'iana' },
    'audio/vnd.lucent.voice': { source: 'iana', extensions: ['lvp'] },
    'audio/vnd.ms-playready.media.pya': { source: 'iana', extensions: ['pya'] },
    'audio/vnd.nokia.mobile-xmf': { source: 'iana' },
    'audio/vnd.nortel.vbk': { source: 'iana' },
    'audio/vnd.nuera.ecelp4800': { source: 'iana', extensions: ['ecelp4800'] },
    'audio/vnd.nuera.ecelp7470': { source: 'iana', extensions: ['ecelp7470'] },
    'audio/vnd.nuera.ecelp9600': { source: 'iana', extensions: ['ecelp9600'] },
    'audio/vnd.octel.sbc': { source: 'iana' },
    'audio/vnd.presonus.multitrack': { source: 'iana' },
    'audio/vnd.qcelp': { source: 'iana' },
    'audio/vnd.rhetorex.32kadpcm': { source: 'iana' },
    'audio/vnd.rip': { source: 'iana', extensions: ['rip'] },
    'audio/vnd.rn-realaudio': { compressible: !1 },
    'audio/vnd.sealedmedia.softseal.mpeg': { source: 'iana' },
    'audio/vnd.vmx.cvsd': { source: 'iana' },
    'audio/vnd.wave': { compressible: !1 },
    'audio/vorbis': { source: 'iana', compressible: !1 },
    'audio/vorbis-config': { source: 'iana' },
    'audio/wav': { compressible: !1, extensions: ['wav'] },
    'audio/wave': { compressible: !1, extensions: ['wav'] },
    'audio/webm': { source: 'apache', compressible: !1, extensions: ['weba'] },
    'audio/x-aac': { source: 'apache', compressible: !1, extensions: ['aac'] },
    'audio/x-aiff': { source: 'apache', extensions: ['aif', 'aiff', 'aifc'] },
    'audio/x-caf': { source: 'apache', compressible: !1, extensions: ['caf'] },
    'audio/x-flac': { source: 'apache', extensions: ['flac'] },
    'audio/x-m4a': { source: 'nginx', extensions: ['m4a'] },
    'audio/x-matroska': { source: 'apache', extensions: ['mka'] },
    'audio/x-mpegurl': { source: 'apache', extensions: ['m3u'] },
    'audio/x-ms-wax': { source: 'apache', extensions: ['wax'] },
    'audio/x-ms-wma': { source: 'apache', extensions: ['wma'] },
    'audio/x-pn-realaudio': { source: 'apache', extensions: ['ram', 'ra'] },
    'audio/x-pn-realaudio-plugin': { source: 'apache', extensions: ['rmp'] },
    'audio/x-realaudio': { source: 'nginx', extensions: ['ra'] },
    'audio/x-tta': { source: 'apache' },
    'audio/x-wav': { source: 'apache', extensions: ['wav'] },
    'audio/xm': { source: 'apache', extensions: ['xm'] },
    'chemical/x-cdx': { source: 'apache', extensions: ['cdx'] },
    'chemical/x-cif': { source: 'apache', extensions: ['cif'] },
    'chemical/x-cmdf': { source: 'apache', extensions: ['cmdf'] },
    'chemical/x-cml': { source: 'apache', extensions: ['cml'] },
    'chemical/x-csml': { source: 'apache', extensions: ['csml'] },
    'chemical/x-pdb': { source: 'apache' },
    'chemical/x-xyz': { source: 'apache', extensions: ['xyz'] },
    'font/collection': { source: 'iana', extensions: ['ttc'] },
    'font/otf': { source: 'iana', compressible: !0, extensions: ['otf'] },
    'font/sfnt': { source: 'iana' },
    'font/ttf': { source: 'iana', compressible: !0, extensions: ['ttf'] },
    'font/woff': { source: 'iana', extensions: ['woff'] },
    'font/woff2': { source: 'iana', extensions: ['woff2'] },
    'image/aces': { source: 'iana', extensions: ['exr'] },
    'image/apng': { compressible: !1, extensions: ['apng'] },
    'image/avci': { source: 'iana', extensions: ['avci'] },
    'image/avcs': { source: 'iana', extensions: ['avcs'] },
    'image/avif': { source: 'iana', compressible: !1, extensions: ['avif'] },
    'image/bmp': { source: 'iana', compressible: !0, extensions: ['bmp'] },
    'image/cgm': { source: 'iana', extensions: ['cgm'] },
    'image/dicom-rle': { source: 'iana', extensions: ['drle'] },
    'image/emf': { source: 'iana', extensions: ['emf'] },
    'image/fits': { source: 'iana', extensions: ['fits'] },
    'image/g3fax': { source: 'iana', extensions: ['g3'] },
    'image/gif': { source: 'iana', compressible: !1, extensions: ['gif'] },
    'image/heic': { source: 'iana', extensions: ['heic'] },
    'image/heic-sequence': { source: 'iana', extensions: ['heics'] },
    'image/heif': { source: 'iana', extensions: ['heif'] },
    'image/heif-sequence': { source: 'iana', extensions: ['heifs'] },
    'image/hej2k': { source: 'iana', extensions: ['hej2'] },
    'image/hsj2': { source: 'iana', extensions: ['hsj2'] },
    'image/ief': { source: 'iana', extensions: ['ief'] },
    'image/jls': { source: 'iana', extensions: ['jls'] },
    'image/jp2': { source: 'iana', compressible: !1, extensions: ['jp2', 'jpg2'] },
    'image/jpeg': { source: 'iana', compressible: !1, extensions: ['jpeg', 'jpg', 'jpe'] },
    'image/jph': { source: 'iana', extensions: ['jph'] },
    'image/jphc': { source: 'iana', extensions: ['jhc'] },
    'image/jpm': { source: 'iana', compressible: !1, extensions: ['jpm'] },
    'image/jpx': { source: 'iana', compressible: !1, extensions: ['jpx', 'jpf'] },
    'image/jxr': { source: 'iana', extensions: ['jxr'] },
    'image/jxra': { source: 'iana', extensions: ['jxra'] },
    'image/jxrs': { source: 'iana', extensions: ['jxrs'] },
    'image/jxs': { source: 'iana', extensions: ['jxs'] },
    'image/jxsc': { source: 'iana', extensions: ['jxsc'] },
    'image/jxsi': { source: 'iana', extensions: ['jxsi'] },
    'image/jxss': { source: 'iana', extensions: ['jxss'] },
    'image/ktx': { source: 'iana', extensions: ['ktx'] },
    'image/ktx2': { source: 'iana', extensions: ['ktx2'] },
    'image/naplps': { source: 'iana' },
    'image/pjpeg': { compressible: !1 },
    'image/png': { source: 'iana', compressible: !1, extensions: ['png'] },
    'image/prs.btif': { source: 'iana', extensions: ['btif'] },
    'image/prs.pti': { source: 'iana', extensions: ['pti'] },
    'image/pwg-raster': { source: 'iana' },
    'image/sgi': { source: 'apache', extensions: ['sgi'] },
    'image/svg+xml': { source: 'iana', compressible: !0, extensions: ['svg', 'svgz'] },
    'image/t38': { source: 'iana', extensions: ['t38'] },
    'image/tiff': { source: 'iana', compressible: !1, extensions: ['tif', 'tiff'] },
    'image/tiff-fx': { source: 'iana', extensions: ['tfx'] },
    'image/vnd.adobe.photoshop': { source: 'iana', compressible: !0, extensions: ['psd'] },
    'image/vnd.airzip.accelerator.azv': { source: 'iana', extensions: ['azv'] },
    'image/vnd.cns.inf2': { source: 'iana' },
    'image/vnd.dece.graphic': { source: 'iana', extensions: ['uvi', 'uvvi', 'uvg', 'uvvg'] },
    'image/vnd.djvu': { source: 'iana', extensions: ['djvu', 'djv'] },
    'image/vnd.dvb.subtitle': { source: 'iana', extensions: ['sub'] },
    'image/vnd.dwg': { source: 'iana', extensions: ['dwg'] },
    'image/vnd.dxf': { source: 'iana', extensions: ['dxf'] },
    'image/vnd.fastbidsheet': { source: 'iana', extensions: ['fbs'] },
    'image/vnd.fpx': { source: 'iana', extensions: ['fpx'] },
    'image/vnd.fst': { source: 'iana', extensions: ['fst'] },
    'image/vnd.fujixerox.edmics-mmr': { source: 'iana', extensions: ['mmr'] },
    'image/vnd.fujixerox.edmics-rlc': { source: 'iana', extensions: ['rlc'] },
    'image/vnd.globalgraphics.pgb': { source: 'iana' },
    'image/vnd.microsoft.icon': { source: 'iana', compressible: !0, extensions: ['ico'] },
    'image/vnd.mix': { source: 'iana' },
    'image/vnd.mozilla.apng': { source: 'iana' },
    'image/vnd.ms-dds': { compressible: !0, extensions: ['dds'] },
    'image/vnd.ms-modi': { source: 'iana', extensions: ['mdi'] },
    'image/vnd.ms-photo': { source: 'apache', extensions: ['wdp'] },
    'image/vnd.net-fpx': { source: 'iana', extensions: ['npx'] },
    'image/vnd.pco.b16': { source: 'iana', extensions: ['b16'] },
    'image/vnd.radiance': { source: 'iana' },
    'image/vnd.sealed.png': { source: 'iana' },
    'image/vnd.sealedmedia.softseal.gif': { source: 'iana' },
    'image/vnd.sealedmedia.softseal.jpg': { source: 'iana' },
    'image/vnd.svf': { source: 'iana' },
    'image/vnd.tencent.tap': { source: 'iana', extensions: ['tap'] },
    'image/vnd.valve.source.texture': { source: 'iana', extensions: ['vtf'] },
    'image/vnd.wap.wbmp': { source: 'iana', extensions: ['wbmp'] },
    'image/vnd.xiff': { source: 'iana', extensions: ['xif'] },
    'image/vnd.zbrush.pcx': { source: 'iana', extensions: ['pcx'] },
    'image/webp': { source: 'apache', extensions: ['webp'] },
    'image/wmf': { source: 'iana', extensions: ['wmf'] },
    'image/x-3ds': { source: 'apache', extensions: ['3ds'] },
    'image/x-cmu-raster': { source: 'apache', extensions: ['ras'] },
    'image/x-cmx': { source: 'apache', extensions: ['cmx'] },
    'image/x-freehand': { source: 'apache', extensions: ['fh', 'fhc', 'fh4', 'fh5', 'fh7'] },
    'image/x-icon': { source: 'apache', compressible: !0, extensions: ['ico'] },
    'image/x-jng': { source: 'nginx', extensions: ['jng'] },
    'image/x-mrsid-image': { source: 'apache', extensions: ['sid'] },
    'image/x-ms-bmp': { source: 'nginx', compressible: !0, extensions: ['bmp'] },
    'image/x-pcx': { source: 'apache', extensions: ['pcx'] },
    'image/x-pict': { source: 'apache', extensions: ['pic', 'pct'] },
    'image/x-portable-anymap': { source: 'apache', extensions: ['pnm'] },
    'image/x-portable-bitmap': { source: 'apache', extensions: ['pbm'] },
    'image/x-portable-graymap': { source: 'apache', extensions: ['pgm'] },
    'image/x-portable-pixmap': { source: 'apache', extensions: ['ppm'] },
    'image/x-rgb': { source: 'apache', extensions: ['rgb'] },
    'image/x-tga': { source: 'apache', extensions: ['tga'] },
    'image/x-xbitmap': { source: 'apache', extensions: ['xbm'] },
    'image/x-xcf': { compressible: !1 },
    'image/x-xpixmap': { source: 'apache', extensions: ['xpm'] },
    'image/x-xwindowdump': { source: 'apache', extensions: ['xwd'] },
    'message/cpim': { source: 'iana' },
    'message/delivery-status': { source: 'iana' },
    'message/disposition-notification': {
      source: 'iana',
      extensions: ['disposition-notification'],
    },
    'message/external-body': { source: 'iana' },
    'message/feedback-report': { source: 'iana' },
    'message/global': { source: 'iana', extensions: ['u8msg'] },
    'message/global-delivery-status': { source: 'iana', extensions: ['u8dsn'] },
    'message/global-disposition-notification': { source: 'iana', extensions: ['u8mdn'] },
    'message/global-headers': { source: 'iana', extensions: ['u8hdr'] },
    'message/http': { source: 'iana', compressible: !1 },
    'message/imdn+xml': { source: 'iana', compressible: !0 },
    'message/news': { source: 'iana' },
    'message/partial': { source: 'iana', compressible: !1 },
    'message/rfc822': { source: 'iana', compressible: !0, extensions: ['eml', 'mime'] },
    'message/s-http': { source: 'iana' },
    'message/sip': { source: 'iana' },
    'message/sipfrag': { source: 'iana' },
    'message/tracking-status': { source: 'iana' },
    'message/vnd.si.simp': { source: 'iana' },
    'message/vnd.wfa.wsc': { source: 'iana', extensions: ['wsc'] },
    'model/3mf': { source: 'iana', extensions: ['3mf'] },
    'model/e57': { source: 'iana' },
    'model/gltf+json': { source: 'iana', compressible: !0, extensions: ['gltf'] },
    'model/gltf-binary': { source: 'iana', compressible: !0, extensions: ['glb'] },
    'model/iges': { source: 'iana', compressible: !1, extensions: ['igs', 'iges'] },
    'model/mesh': { source: 'iana', compressible: !1, extensions: ['msh', 'mesh', 'silo'] },
    'model/mtl': { source: 'iana', extensions: ['mtl'] },
    'model/obj': { source: 'iana', extensions: ['obj'] },
    'model/step': { source: 'iana' },
    'model/step+xml': { source: 'iana', compressible: !0, extensions: ['stpx'] },
    'model/step+zip': { source: 'iana', compressible: !1, extensions: ['stpz'] },
    'model/step-xml+zip': { source: 'iana', compressible: !1, extensions: ['stpxz'] },
    'model/stl': { source: 'iana', extensions: ['stl'] },
    'model/vnd.collada+xml': { source: 'iana', compressible: !0, extensions: ['dae'] },
    'model/vnd.dwf': { source: 'iana', extensions: ['dwf'] },
    'model/vnd.flatland.3dml': { source: 'iana' },
    'model/vnd.gdl': { source: 'iana', extensions: ['gdl'] },
    'model/vnd.gs-gdl': { source: 'apache' },
    'model/vnd.gs.gdl': { source: 'iana' },
    'model/vnd.gtw': { source: 'iana', extensions: ['gtw'] },
    'model/vnd.moml+xml': { source: 'iana', compressible: !0 },
    'model/vnd.mts': { source: 'iana', extensions: ['mts'] },
    'model/vnd.opengex': { source: 'iana', extensions: ['ogex'] },
    'model/vnd.parasolid.transmit.binary': { source: 'iana', extensions: ['x_b'] },
    'model/vnd.parasolid.transmit.text': { source: 'iana', extensions: ['x_t'] },
    'model/vnd.pytha.pyox': { source: 'iana' },
    'model/vnd.rosette.annotated-data-model': { source: 'iana' },
    'model/vnd.sap.vds': { source: 'iana', extensions: ['vds'] },
    'model/vnd.usdz+zip': { source: 'iana', compressible: !1, extensions: ['usdz'] },
    'model/vnd.valve.source.compiled-map': { source: 'iana', extensions: ['bsp'] },
    'model/vnd.vtu': { source: 'iana', extensions: ['vtu'] },
    'model/vrml': { source: 'iana', compressible: !1, extensions: ['wrl', 'vrml'] },
    'model/x3d+binary': { source: 'apache', compressible: !1, extensions: ['x3db', 'x3dbz'] },
    'model/x3d+fastinfoset': { source: 'iana', extensions: ['x3db'] },
    'model/x3d+vrml': { source: 'apache', compressible: !1, extensions: ['x3dv', 'x3dvz'] },
    'model/x3d+xml': { source: 'iana', compressible: !0, extensions: ['x3d', 'x3dz'] },
    'model/x3d-vrml': { source: 'iana', extensions: ['x3dv'] },
    'multipart/alternative': { source: 'iana', compressible: !1 },
    'multipart/appledouble': { source: 'iana' },
    'multipart/byteranges': { source: 'iana' },
    'multipart/digest': { source: 'iana' },
    'multipart/encrypted': { source: 'iana', compressible: !1 },
    'multipart/form-data': { source: 'iana', compressible: !1 },
    'multipart/header-set': { source: 'iana' },
    'multipart/mixed': { source: 'iana' },
    'multipart/multilingual': { source: 'iana' },
    'multipart/parallel': { source: 'iana' },
    'multipart/related': { source: 'iana', compressible: !1 },
    'multipart/report': { source: 'iana' },
    'multipart/signed': { source: 'iana', compressible: !1 },
    'multipart/vnd.bint.med-plus': { source: 'iana' },
    'multipart/voice-message': { source: 'iana' },
    'multipart/x-mixed-replace': { source: 'iana' },
    'text/1d-interleaved-parityfec': { source: 'iana' },
    'text/cache-manifest': {
      source: 'iana',
      compressible: !0,
      extensions: ['appcache', 'manifest'],
    },
    'text/calendar': { source: 'iana', extensions: ['ics', 'ifb'] },
    'text/calender': { compressible: !0 },
    'text/cmd': { compressible: !0 },
    'text/coffeescript': { extensions: ['coffee', 'litcoffee'] },
    'text/cql': { source: 'iana' },
    'text/cql-expression': { source: 'iana' },
    'text/cql-identifier': { source: 'iana' },
    'text/css': { source: 'iana', charset: 'UTF-8', compressible: !0, extensions: ['css'] },
    'text/csv': { source: 'iana', compressible: !0, extensions: ['csv'] },
    'text/csv-schema': { source: 'iana' },
    'text/directory': { source: 'iana' },
    'text/dns': { source: 'iana' },
    'text/ecmascript': { source: 'iana' },
    'text/encaprtp': { source: 'iana' },
    'text/enriched': { source: 'iana' },
    'text/fhirpath': { source: 'iana' },
    'text/flexfec': { source: 'iana' },
    'text/fwdred': { source: 'iana' },
    'text/gff3': { source: 'iana' },
    'text/grammar-ref-list': { source: 'iana' },
    'text/html': { source: 'iana', compressible: !0, extensions: ['html', 'htm', 'shtml'] },
    'text/jade': { extensions: ['jade'] },
    'text/javascript': { source: 'iana', compressible: !0 },
    'text/jcr-cnd': { source: 'iana' },
    'text/jsx': { compressible: !0, extensions: ['jsx'] },
    'text/less': { compressible: !0, extensions: ['less'] },
    'text/markdown': { source: 'iana', compressible: !0, extensions: ['markdown', 'md'] },
    'text/mathml': { source: 'nginx', extensions: ['mml'] },
    'text/mdx': { compressible: !0, extensions: ['mdx'] },
    'text/mizar': { source: 'iana' },
    'text/n3': { source: 'iana', charset: 'UTF-8', compressible: !0, extensions: ['n3'] },
    'text/parameters': { source: 'iana', charset: 'UTF-8' },
    'text/parityfec': { source: 'iana' },
    'text/plain': {
      source: 'iana',
      compressible: !0,
      extensions: ['txt', 'text', 'conf', 'def', 'list', 'log', 'in', 'ini'],
    },
    'text/provenance-notation': { source: 'iana', charset: 'UTF-8' },
    'text/prs.fallenstein.rst': { source: 'iana' },
    'text/prs.lines.tag': { source: 'iana', extensions: ['dsc'] },
    'text/prs.prop.logic': { source: 'iana' },
    'text/raptorfec': { source: 'iana' },
    'text/red': { source: 'iana' },
    'text/rfc822-headers': { source: 'iana' },
    'text/richtext': { source: 'iana', compressible: !0, extensions: ['rtx'] },
    'text/rtf': { source: 'iana', compressible: !0, extensions: ['rtf'] },
    'text/rtp-enc-aescm128': { source: 'iana' },
    'text/rtploopback': { source: 'iana' },
    'text/rtx': { source: 'iana' },
    'text/sgml': { source: 'iana', extensions: ['sgml', 'sgm'] },
    'text/shaclc': { source: 'iana' },
    'text/shex': { source: 'iana', extensions: ['shex'] },
    'text/slim': { extensions: ['slim', 'slm'] },
    'text/spdx': { source: 'iana', extensions: ['spdx'] },
    'text/strings': { source: 'iana' },
    'text/stylus': { extensions: ['stylus', 'styl'] },
    'text/t140': { source: 'iana' },
    'text/tab-separated-values': { source: 'iana', compressible: !0, extensions: ['tsv'] },
    'text/troff': { source: 'iana', extensions: ['t', 'tr', 'roff', 'man', 'me', 'ms'] },
    'text/turtle': { source: 'iana', charset: 'UTF-8', extensions: ['ttl'] },
    'text/ulpfec': { source: 'iana' },
    'text/uri-list': { source: 'iana', compressible: !0, extensions: ['uri', 'uris', 'urls'] },
    'text/vcard': { source: 'iana', compressible: !0, extensions: ['vcard'] },
    'text/vnd.a': { source: 'iana' },
    'text/vnd.abc': { source: 'iana' },
    'text/vnd.ascii-art': { source: 'iana' },
    'text/vnd.curl': { source: 'iana', extensions: ['curl'] },
    'text/vnd.curl.dcurl': { source: 'apache', extensions: ['dcurl'] },
    'text/vnd.curl.mcurl': { source: 'apache', extensions: ['mcurl'] },
    'text/vnd.curl.scurl': { source: 'apache', extensions: ['scurl'] },
    'text/vnd.debian.copyright': { source: 'iana', charset: 'UTF-8' },
    'text/vnd.dmclientscript': { source: 'iana' },
    'text/vnd.dvb.subtitle': { source: 'iana', extensions: ['sub'] },
    'text/vnd.esmertec.theme-descriptor': { source: 'iana', charset: 'UTF-8' },
    'text/vnd.familysearch.gedcom': { source: 'iana', extensions: ['ged'] },
    'text/vnd.ficlab.flt': { source: 'iana' },
    'text/vnd.fly': { source: 'iana', extensions: ['fly'] },
    'text/vnd.fmi.flexstor': { source: 'iana', extensions: ['flx'] },
    'text/vnd.gml': { source: 'iana' },
    'text/vnd.graphviz': { source: 'iana', extensions: ['gv'] },
    'text/vnd.hans': { source: 'iana' },
    'text/vnd.hgl': { source: 'iana' },
    'text/vnd.in3d.3dml': { source: 'iana', extensions: ['3dml'] },
    'text/vnd.in3d.spot': { source: 'iana', extensions: ['spot'] },
    'text/vnd.iptc.newsml': { source: 'iana' },
    'text/vnd.iptc.nitf': { source: 'iana' },
    'text/vnd.latex-z': { source: 'iana' },
    'text/vnd.motorola.reflex': { source: 'iana' },
    'text/vnd.ms-mediapackage': { source: 'iana' },
    'text/vnd.net2phone.commcenter.command': { source: 'iana' },
    'text/vnd.radisys.msml-basic-layout': { source: 'iana' },
    'text/vnd.senx.warpscript': { source: 'iana' },
    'text/vnd.si.uricatalogue': { source: 'iana' },
    'text/vnd.sosi': { source: 'iana' },
    'text/vnd.sun.j2me.app-descriptor': { source: 'iana', charset: 'UTF-8', extensions: ['jad'] },
    'text/vnd.trolltech.linguist': { source: 'iana', charset: 'UTF-8' },
    'text/vnd.wap.si': { source: 'iana' },
    'text/vnd.wap.sl': { source: 'iana' },
    'text/vnd.wap.wml': { source: 'iana', extensions: ['wml'] },
    'text/vnd.wap.wmlscript': { source: 'iana', extensions: ['wmls'] },
    'text/vtt': { source: 'iana', charset: 'UTF-8', compressible: !0, extensions: ['vtt'] },
    'text/x-asm': { source: 'apache', extensions: ['s', 'asm'] },
    'text/x-c': { source: 'apache', extensions: ['c', 'cc', 'cxx', 'cpp', 'h', 'hh', 'dic'] },
    'text/x-component': { source: 'nginx', extensions: ['htc'] },
    'text/x-fortran': { source: 'apache', extensions: ['f', 'for', 'f77', 'f90'] },
    'text/x-gwt-rpc': { compressible: !0 },
    'text/x-handlebars-template': { extensions: ['hbs'] },
    'text/x-java-source': { source: 'apache', extensions: ['java'] },
    'text/x-jquery-tmpl': { compressible: !0 },
    'text/x-lua': { extensions: ['lua'] },
    'text/x-markdown': { compressible: !0, extensions: ['mkd'] },
    'text/x-nfo': { source: 'apache', extensions: ['nfo'] },
    'text/x-opml': { source: 'apache', extensions: ['opml'] },
    'text/x-org': { compressible: !0, extensions: ['org'] },
    'text/x-pascal': { source: 'apache', extensions: ['p', 'pas'] },
    'text/x-processing': { compressible: !0, extensions: ['pde'] },
    'text/x-sass': { extensions: ['sass'] },
    'text/x-scss': { extensions: ['scss'] },
    'text/x-setext': { source: 'apache', extensions: ['etx'] },
    'text/x-sfv': { source: 'apache', extensions: ['sfv'] },
    'text/x-suse-ymp': { compressible: !0, extensions: ['ymp'] },
    'text/x-uuencode': { source: 'apache', extensions: ['uu'] },
    'text/x-vcalendar': { source: 'apache', extensions: ['vcs'] },
    'text/x-vcard': { source: 'apache', extensions: ['vcf'] },
    'text/xml': { source: 'iana', compressible: !0, extensions: ['xml'] },
    'text/xml-external-parsed-entity': { source: 'iana' },
    'text/yaml': { compressible: !0, extensions: ['yaml', 'yml'] },
    'video/1d-interleaved-parityfec': { source: 'iana' },
    'video/3gpp': { source: 'iana', extensions: ['3gp', '3gpp'] },
    'video/3gpp-tt': { source: 'iana' },
    'video/3gpp2': { source: 'iana', extensions: ['3g2'] },
    'video/av1': { source: 'iana' },
    'video/bmpeg': { source: 'iana' },
    'video/bt656': { source: 'iana' },
    'video/celb': { source: 'iana' },
    'video/dv': { source: 'iana' },
    'video/encaprtp': { source: 'iana' },
    'video/ffv1': { source: 'iana' },
    'video/flexfec': { source: 'iana' },
    'video/h261': { source: 'iana', extensions: ['h261'] },
    'video/h263': { source: 'iana', extensions: ['h263'] },
    'video/h263-1998': { source: 'iana' },
    'video/h263-2000': { source: 'iana' },
    'video/h264': { source: 'iana', extensions: ['h264'] },
    'video/h264-rcdo': { source: 'iana' },
    'video/h264-svc': { source: 'iana' },
    'video/h265': { source: 'iana' },
    'video/iso.segment': { source: 'iana', extensions: ['m4s'] },
    'video/jpeg': { source: 'iana', extensions: ['jpgv'] },
    'video/jpeg2000': { source: 'iana' },
    'video/jpm': { source: 'apache', extensions: ['jpm', 'jpgm'] },
    'video/jxsv': { source: 'iana' },
    'video/mj2': { source: 'iana', extensions: ['mj2', 'mjp2'] },
    'video/mp1s': { source: 'iana' },
    'video/mp2p': { source: 'iana' },
    'video/mp2t': { source: 'iana', extensions: ['ts'] },
    'video/mp4': { source: 'iana', compressible: !1, extensions: ['mp4', 'mp4v', 'mpg4'] },
    'video/mp4v-es': { source: 'iana' },
    'video/mpeg': {
      source: 'iana',
      compressible: !1,
      extensions: ['mpeg', 'mpg', 'mpe', 'm1v', 'm2v'],
    },
    'video/mpeg4-generic': { source: 'iana' },
    'video/mpv': { source: 'iana' },
    'video/nv': { source: 'iana' },
    'video/ogg': { source: 'iana', compressible: !1, extensions: ['ogv'] },
    'video/parityfec': { source: 'iana' },
    'video/pointer': { source: 'iana' },
    'video/quicktime': { source: 'iana', compressible: !1, extensions: ['qt', 'mov'] },
    'video/raptorfec': { source: 'iana' },
    'video/raw': { source: 'iana' },
    'video/rtp-enc-aescm128': { source: 'iana' },
    'video/rtploopback': { source: 'iana' },
    'video/rtx': { source: 'iana' },
    'video/scip': { source: 'iana' },
    'video/smpte291': { source: 'iana' },
    'video/smpte292m': { source: 'iana' },
    'video/ulpfec': { source: 'iana' },
    'video/vc1': { source: 'iana' },
    'video/vc2': { source: 'iana' },
    'video/vnd.cctv': { source: 'iana' },
    'video/vnd.dece.hd': { source: 'iana', extensions: ['uvh', 'uvvh'] },
    'video/vnd.dece.mobile': { source: 'iana', extensions: ['uvm', 'uvvm'] },
    'video/vnd.dece.mp4': { source: 'iana' },
    'video/vnd.dece.pd': { source: 'iana', extensions: ['uvp', 'uvvp'] },
    'video/vnd.dece.sd': { source: 'iana', extensions: ['uvs', 'uvvs'] },
    'video/vnd.dece.video': { source: 'iana', extensions: ['uvv', 'uvvv'] },
    'video/vnd.directv.mpeg': { source: 'iana' },
    'video/vnd.directv.mpeg-tts': { source: 'iana' },
    'video/vnd.dlna.mpeg-tts': { source: 'iana' },
    'video/vnd.dvb.file': { source: 'iana', extensions: ['dvb'] },
    'video/vnd.fvt': { source: 'iana', extensions: ['fvt'] },
    'video/vnd.hns.video': { source: 'iana' },
    'video/vnd.iptvforum.1dparityfec-1010': { source: 'iana' },
    'video/vnd.iptvforum.1dparityfec-2005': { source: 'iana' },
    'video/vnd.iptvforum.2dparityfec-1010': { source: 'iana' },
    'video/vnd.iptvforum.2dparityfec-2005': { source: 'iana' },
    'video/vnd.iptvforum.ttsavc': { source: 'iana' },
    'video/vnd.iptvforum.ttsmpeg2': { source: 'iana' },
    'video/vnd.motorola.video': { source: 'iana' },
    'video/vnd.motorola.videop': { source: 'iana' },
    'video/vnd.mpegurl': { source: 'iana', extensions: ['mxu', 'm4u'] },
    'video/vnd.ms-playready.media.pyv': { source: 'iana', extensions: ['pyv'] },
    'video/vnd.nokia.interleaved-multimedia': { source: 'iana' },
    'video/vnd.nokia.mp4vr': { source: 'iana' },
    'video/vnd.nokia.videovoip': { source: 'iana' },
    'video/vnd.objectvideo': { source: 'iana' },
    'video/vnd.radgamettools.bink': { source: 'iana' },
    'video/vnd.radgamettools.smacker': { source: 'iana' },
    'video/vnd.sealed.mpeg1': { source: 'iana' },
    'video/vnd.sealed.mpeg4': { source: 'iana' },
    'video/vnd.sealed.swf': { source: 'iana' },
    'video/vnd.sealedmedia.softseal.mov': { source: 'iana' },
    'video/vnd.uvvu.mp4': { source: 'iana', extensions: ['uvu', 'uvvu'] },
    'video/vnd.vivo': { source: 'iana', extensions: ['viv'] },
    'video/vnd.youtube.yt': { source: 'iana' },
    'video/vp8': { source: 'iana' },
    'video/vp9': { source: 'iana' },
    'video/webm': { source: 'apache', compressible: !1, extensions: ['webm'] },
    'video/x-f4v': { source: 'apache', extensions: ['f4v'] },
    'video/x-fli': { source: 'apache', extensions: ['fli'] },
    'video/x-flv': { source: 'apache', compressible: !1, extensions: ['flv'] },
    'video/x-m4v': { source: 'apache', extensions: ['m4v'] },
    'video/x-matroska': { source: 'apache', compressible: !1, extensions: ['mkv', 'mk3d', 'mks'] },
    'video/x-mng': { source: 'apache', extensions: ['mng'] },
    'video/x-ms-asf': { source: 'apache', extensions: ['asf', 'asx'] },
    'video/x-ms-vob': { source: 'apache', extensions: ['vob'] },
    'video/x-ms-wm': { source: 'apache', extensions: ['wm'] },
    'video/x-ms-wmv': { source: 'apache', compressible: !1, extensions: ['wmv'] },
    'video/x-ms-wmx': { source: 'apache', extensions: ['wmx'] },
    'video/x-ms-wvx': { source: 'apache', extensions: ['wvx'] },
    'video/x-msvideo': { source: 'apache', extensions: ['avi'] },
    'video/x-sgi-movie': { source: 'apache', extensions: ['movie'] },
    'video/x-smv': { source: 'apache', extensions: ['smv'] },
    'x-conference/x-cooltalk': { source: 'apache', extensions: ['ice'] },
    'x-shader/x-fragment': { compressible: !0 },
    'x-shader/x-vertex': { compressible: !0 },
  };
});
var ro = _((Eh, oo) => {
  oo.exports = so();
});
var po = _((Ae) => {
  'use strict';
  var la = ro(),
    Cp = V('path').extname,
    io = /^\s*([^;\s]*)(?:;|\s|$)/,
    Fp = /^text\//i;
  Ae.charset = co;
  Ae.charsets = { lookup: co };
  Ae.contentType = Lp;
  Ae.extension = Np;
  Ae.extensions = Object.create(null);
  Ae.lookup = Dp;
  Ae.types = Object.create(null);
  Vp(Ae.extensions, Ae.types);
  function co(e) {
    if (!e || typeof e != 'string') return !1;
    var t = io.exec(e),
      a = t && la[t[1].toLowerCase()];
    return a && a.charset ? a.charset : t && Fp.test(t[1]) ? 'UTF-8' : !1;
  }
  function Lp(e) {
    if (!e || typeof e != 'string') return !1;
    var t = e.indexOf('/') === -1 ? Ae.lookup(e) : e;
    if (!t) return !1;
    if (t.indexOf('charset') === -1) {
      var a = Ae.charset(t);
      a && (t += '; charset=' + a.toLowerCase());
    }
    return t;
  }
  function Np(e) {
    if (!e || typeof e != 'string') return !1;
    var t = io.exec(e),
      a = t && Ae.extensions[t[1].toLowerCase()];
    return !a || !a.length ? !1 : a[0];
  }
  function Dp(e) {
    if (!e || typeof e != 'string') return !1;
    var t = Cp('x.' + e)
      .toLowerCase()
      .substr(1);
    return (t && Ae.types[t]) || !1;
  }
  function Vp(e, t) {
    var a = ['nginx', 'apache', void 0, 'iana'];
    Object.keys(la).forEach(function (s) {
      var o = la[s],
        r = o.extensions;
      if (!(!r || !r.length)) {
        e[s] = r;
        for (var i = 0; i < r.length; i++) {
          var c = r[i];
          if (t[c]) {
            var p = a.indexOf(la[t[c]].source),
              l = a.indexOf(o.source);
            if (
              t[c] !== 'application/octet-stream' &&
              (p > l || (p === l && t[c].substr(0, 12) === 'application/'))
            )
              continue;
          }
          t[c] = s;
        }
      }
    });
  }
});
var uo = _((Rh, lo) => {
  lo.exports = qp;
  function qp(e) {
    var t =
      typeof setImmediate == 'function'
        ? setImmediate
        : typeof process == 'object' && typeof process.nextTick == 'function'
          ? process.nextTick
          : null;
    t ? t(e) : setTimeout(e, 0);
  }
});
var Qa = _((Th, fo) => {
  var mo = uo();
  fo.exports = Mp;
  function Mp(e) {
    var t = !1;
    return (
      mo(function () {
        t = !0;
      }),
      function (n, s) {
        t
          ? e(n, s)
          : mo(function () {
              e(n, s);
            });
      }
    );
  }
});
var Ja = _((jh, xo) => {
  xo.exports = zp;
  function zp(e) {
    (Object.keys(e.jobs).forEach(Hp.bind(e)), (e.jobs = {}));
  }
  function Hp(e) {
    typeof this.jobs[e] == 'function' && this.jobs[e]();
  }
});
var Za = _((Uh, bo) => {
  var ho = Qa(),
    $p = Ja();
  bo.exports = Gp;
  function Gp(e, t, a, n) {
    var s = a.keyedList ? a.keyedList[a.index] : a.index;
    a.jobs[s] = Yp(t, s, e[s], function (o, r) {
      s in a.jobs && (delete a.jobs[s], o ? $p(a) : (a.results[s] = r), n(o, a.results));
    });
  }
  function Yp(e, t, a, n) {
    var s;
    return (e.length == 2 ? (s = e(a, ho(n))) : (s = e(a, t, ho(n))), s);
  }
});
var en = _((Ih, vo) => {
  vo.exports = Wp;
  function Wp(e, t) {
    var a = !Array.isArray(e),
      n = {
        index: 0,
        keyedList: a || t ? Object.keys(e) : null,
        jobs: {},
        results: a ? {} : [],
        size: a ? Object.keys(e).length : e.length,
      };
    return (
      t &&
        n.keyedList.sort(
          a
            ? t
            : function (s, o) {
                return t(e[s], e[o]);
              },
        ),
      n
    );
  }
});
var tn = _((Bh, go) => {
  var Xp = Ja(),
    Kp = Qa();
  go.exports = Qp;
  function Qp(e) {
    Object.keys(this.jobs).length &&
      ((this.index = this.size), Xp(this), Kp(e)(null, this.results));
  }
});
var So = _((kh, yo) => {
  var Jp = Za(),
    Zp = en(),
    el = tn();
  yo.exports = tl;
  function tl(e, t, a) {
    for (var n = Zp(e); n.index < (n.keyedList || e).length;)
      (Jp(e, t, n, function (s, o) {
        if (s) {
          a(s, o);
          return;
        }
        if (Object.keys(n.jobs).length === 0) {
          a(null, n.results);
          return;
        }
      }),
        n.index++);
    return el.bind(n, a);
  }
});
var an = _((Ch, ua) => {
  var wo = Za(),
    al = en(),
    nl = tn();
  ua.exports = sl;
  ua.exports.ascending = Oo;
  ua.exports.descending = ol;
  function sl(e, t, a, n) {
    var s = al(e, a);
    return (
      wo(e, t, s, function o(r, i) {
        if (r) {
          n(r, i);
          return;
        }
        if ((s.index++, s.index < (s.keyedList || e).length)) {
          wo(e, t, s, o);
          return;
        }
        n(null, s.results);
      }),
      nl.bind(s, n)
    );
  }
  function Oo(e, t) {
    return e < t ? -1 : e > t ? 1 : 0;
  }
  function ol(e, t) {
    return -1 * Oo(e, t);
  }
});
var Po = _((Fh, Ao) => {
  var rl = an();
  Ao.exports = il;
  function il(e, t, a) {
    return rl(e, t, null, a);
  }
});
var _o = _((Lh, Eo) => {
  Eo.exports = { parallel: So(), serial: Po(), serialOrdered: an() };
});
var nn = _((Nh, Ro) => {
  'use strict';
  Ro.exports = Object;
});
var jo = _((Dh, To) => {
  'use strict';
  To.exports = Error;
});
var Io = _((Vh, Uo) => {
  'use strict';
  Uo.exports = EvalError;
});
var ko = _((qh, Bo) => {
  'use strict';
  Bo.exports = RangeError;
});
var Fo = _((Mh, Co) => {
  'use strict';
  Co.exports = ReferenceError;
});
var No = _((zh, Lo) => {
  'use strict';
  Lo.exports = SyntaxError;
});
var da = _((Hh, Do) => {
  'use strict';
  Do.exports = TypeError;
});
var qo = _(($h, Vo) => {
  'use strict';
  Vo.exports = URIError;
});
var zo = _((Gh, Mo) => {
  'use strict';
  Mo.exports = Math.abs;
});
var $o = _((Yh, Ho) => {
  'use strict';
  Ho.exports = Math.floor;
});
var Yo = _((Wh, Go) => {
  'use strict';
  Go.exports = Math.max;
});
var Xo = _((Xh, Wo) => {
  'use strict';
  Wo.exports = Math.min;
});
var Qo = _((Kh, Ko) => {
  'use strict';
  Ko.exports = Math.pow;
});
var Zo = _((Qh, Jo) => {
  'use strict';
  Jo.exports = Math.round;
});
var tr = _((Jh, er) => {
  'use strict';
  er.exports =
    Number.isNaN ||
    function (t) {
      return t !== t;
    };
});
var nr = _((Zh, ar) => {
  'use strict';
  var cl = tr();
  ar.exports = function (t) {
    return cl(t) || t === 0 ? t : t < 0 ? -1 : 1;
  };
});
var or = _((eb, sr) => {
  'use strict';
  sr.exports = Object.getOwnPropertyDescriptor;
});
var sn = _((tb, rr) => {
  'use strict';
  var ma = or();
  if (ma)
    try {
      ma([], 'length');
    } catch {
      ma = null;
    }
  rr.exports = ma;
});
var cr = _((ab, ir) => {
  'use strict';
  var fa = Object.defineProperty || !1;
  if (fa)
    try {
      fa({}, 'a', { value: 1 });
    } catch {
      fa = !1;
    }
  ir.exports = fa;
});
var on = _((nb, pr) => {
  'use strict';
  pr.exports = function () {
    if (typeof Symbol != 'function' || typeof Object.getOwnPropertySymbols != 'function') return !1;
    if (typeof Symbol.iterator == 'symbol') return !0;
    var t = {},
      a = Symbol('test'),
      n = Object(a);
    if (
      typeof a == 'string' ||
      Object.prototype.toString.call(a) !== '[object Symbol]' ||
      Object.prototype.toString.call(n) !== '[object Symbol]'
    )
      return !1;
    var s = 42;
    t[a] = s;
    for (var o in t) return !1;
    if (
      (typeof Object.keys == 'function' && Object.keys(t).length !== 0) ||
      (typeof Object.getOwnPropertyNames == 'function' &&
        Object.getOwnPropertyNames(t).length !== 0)
    )
      return !1;
    var r = Object.getOwnPropertySymbols(t);
    if (r.length !== 1 || r[0] !== a || !Object.prototype.propertyIsEnumerable.call(t, a))
      return !1;
    if (typeof Object.getOwnPropertyDescriptor == 'function') {
      var i = Object.getOwnPropertyDescriptor(t, a);
      if (i.value !== s || i.enumerable !== !0) return !1;
    }
    return !0;
  };
});
var dr = _((sb, ur) => {
  'use strict';
  var lr = typeof Symbol < 'u' && Symbol,
    pl = on();
  ur.exports = function () {
    return typeof lr != 'function' ||
      typeof Symbol != 'function' ||
      typeof lr('foo') != 'symbol' ||
      typeof Symbol('bar') != 'symbol'
      ? !1
      : pl();
  };
});
var rn = _((ob, mr) => {
  'use strict';
  mr.exports = (typeof Reflect < 'u' && Reflect.getPrototypeOf) || null;
});
var cn = _((rb, fr) => {
  'use strict';
  var ll = nn();
  fr.exports = ll.getPrototypeOf || null;
});
var br = _((ib, hr) => {
  'use strict';
  var ul = 'Function.prototype.bind called on incompatible ',
    dl = Object.prototype.toString,
    ml = Math.max,
    fl = '[object Function]',
    xr = function (t, a) {
      for (var n = [], s = 0; s < t.length; s += 1) n[s] = t[s];
      for (var o = 0; o < a.length; o += 1) n[o + t.length] = a[o];
      return n;
    },
    xl = function (t, a) {
      for (var n = [], s = a || 0, o = 0; s < t.length; s += 1, o += 1) n[o] = t[s];
      return n;
    },
    hl = function (e, t) {
      for (var a = '', n = 0; n < e.length; n += 1) ((a += e[n]), n + 1 < e.length && (a += t));
      return a;
    };
  hr.exports = function (t) {
    var a = this;
    if (typeof a != 'function' || dl.apply(a) !== fl) throw new TypeError(ul + a);
    for (
      var n = xl(arguments, 1),
        s,
        o = function () {
          if (this instanceof s) {
            var l = a.apply(this, xr(n, arguments));
            return Object(l) === l ? l : this;
          }
          return a.apply(t, xr(n, arguments));
        },
        r = ml(0, a.length - n.length),
        i = [],
        c = 0;
      c < r;
      c++
    )
      i[c] = '$' + c;
    if (
      ((s = Function(
        'binder',
        'return function (' + hl(i, ',') + '){ return binder.apply(this,arguments); }',
      )(o)),
      a.prototype)
    ) {
      var p = function () {};
      ((p.prototype = a.prototype), (s.prototype = new p()), (p.prototype = null));
    }
    return s;
  };
});
var kt = _((cb, vr) => {
  'use strict';
  var bl = br();
  vr.exports = Function.prototype.bind || bl;
});
var xa = _((pb, gr) => {
  'use strict';
  gr.exports = Function.prototype.call;
});
var pn = _((lb, yr) => {
  'use strict';
  yr.exports = Function.prototype.apply;
});
var wr = _((ub, Sr) => {
  'use strict';
  Sr.exports = typeof Reflect < 'u' && Reflect && Reflect.apply;
});
var Ar = _((db, Or) => {
  'use strict';
  var vl = kt(),
    gl = pn(),
    yl = xa(),
    Sl = wr();
  Or.exports = Sl || vl.call(yl, gl);
});
var Er = _((mb, Pr) => {
  'use strict';
  var wl = kt(),
    Ol = da(),
    Al = xa(),
    Pl = Ar();
  Pr.exports = function (t) {
    if (t.length < 1 || typeof t[0] != 'function') throw new Ol('a function is required');
    return Pl(wl, Al, t);
  };
});
var Ir = _((fb, Ur) => {
  'use strict';
  var El = Er(),
    _r = sn(),
    Tr;
  try {
    Tr = [].__proto__ === Array.prototype;
  } catch (e) {
    if (!e || typeof e != 'object' || !('code' in e) || e.code !== 'ERR_PROTO_ACCESS') throw e;
  }
  var ln = !!Tr && _r && _r(Object.prototype, '__proto__'),
    jr = Object,
    Rr = jr.getPrototypeOf;
  Ur.exports =
    ln && typeof ln.get == 'function'
      ? El([ln.get])
      : typeof Rr == 'function'
        ? function (t) {
            return Rr(t == null ? t : jr(t));
          }
        : !1;
});
var Lr = _((xb, Fr) => {
  'use strict';
  var Br = rn(),
    kr = cn(),
    Cr = Ir();
  Fr.exports = Br
    ? function (t) {
        return Br(t);
      }
    : kr
      ? function (t) {
          if (!t || (typeof t != 'object' && typeof t != 'function'))
            throw new TypeError('getProto: not an object');
          return kr(t);
        }
      : Cr
        ? function (t) {
            return Cr(t);
          }
        : null;
});
var Dr = _((hb, Nr) => {
  'use strict';
  var _l = async function () {}.constructor;
  Nr.exports = () => _l;
});
var qr = _((bb, Vr) => {
  'use strict';
  var Rl = function* () {}.constructor;
  Vr.exports = () => Rl;
});
var zr = _((vb, Mr) => {
  'use strict';
  var Tl = async function* () {}.constructor;
  Mr.exports = () => Tl;
});
var ha = _((gb, Hr) => {
  'use strict';
  var jl = Function.prototype.call,
    Ul = Object.prototype.hasOwnProperty,
    Il = kt();
  Hr.exports = Il.call(jl, Ul);
});
var Kr = _((yb, Xr) => {
  'use strict';
  var F,
    Bl = nn(),
    kl = jo(),
    Cl = Io(),
    Fl = ko(),
    Ll = Fo(),
    ht = No(),
    xt = da(),
    Nl = qo(),
    Dl = zo(),
    Vl = $o(),
    ql = Yo(),
    Ml = Xo(),
    zl = Qo(),
    Hl = Zo(),
    $l = nr(),
    Ft = sn(),
    Gl = cr(),
    un = function () {
      throw new xt();
    },
    Yl = Ft
      ? (function () {
          try {
            return (arguments.callee, un);
          } catch {
            try {
              return Ft(arguments, 'callee').get;
            } catch {
              return un;
            }
          }
        })()
      : un,
    mt = dr()(),
    ue = Lr(),
    Wl = cn(),
    Xl = rn(),
    Wr = pn(),
    Lt = xa(),
    ft = {},
    Kl = typeof Uint8Array > 'u' || !ue ? F : ue(Uint8Array),
    Qe = {
      __proto__: null,
      '%AggregateError%': typeof AggregateError > 'u' ? F : AggregateError,
      '%Array%': Array,
      '%ArrayBuffer%': typeof ArrayBuffer > 'u' ? F : ArrayBuffer,
      '%ArrayIteratorPrototype%': mt && ue ? ue([][Symbol.iterator]()) : F,
      '%AsyncFromSyncIteratorPrototype%': F,
      '%AsyncFunction%': ft,
      '%AsyncGenerator%': ft,
      '%AsyncGeneratorFunction%': ft,
      '%AsyncIteratorPrototype%': ft,
      '%Atomics%': typeof Atomics > 'u' ? F : Atomics,
      '%BigInt%': typeof BigInt > 'u' ? F : BigInt,
      '%BigInt64Array%': typeof BigInt64Array > 'u' ? F : BigInt64Array,
      '%BigUint64Array%': typeof BigUint64Array > 'u' ? F : BigUint64Array,
      '%Boolean%': Boolean,
      '%DataView%': typeof DataView > 'u' ? F : DataView,
      '%Date%': Date,
      '%decodeURI%': decodeURI,
      '%decodeURIComponent%': decodeURIComponent,
      '%encodeURI%': encodeURI,
      '%encodeURIComponent%': encodeURIComponent,
      '%Error%': kl,
      '%eval%': eval,
      '%EvalError%': Cl,
      '%Float16Array%': typeof Float16Array > 'u' ? F : Float16Array,
      '%Float32Array%': typeof Float32Array > 'u' ? F : Float32Array,
      '%Float64Array%': typeof Float64Array > 'u' ? F : Float64Array,
      '%FinalizationRegistry%': typeof FinalizationRegistry > 'u' ? F : FinalizationRegistry,
      '%Function%': Function,
      '%GeneratorFunction%': ft,
      '%Int8Array%': typeof Int8Array > 'u' ? F : Int8Array,
      '%Int16Array%': typeof Int16Array > 'u' ? F : Int16Array,
      '%Int32Array%': typeof Int32Array > 'u' ? F : Int32Array,
      '%isFinite%': isFinite,
      '%isNaN%': isNaN,
      '%IteratorPrototype%': mt && ue ? ue(ue([][Symbol.iterator]())) : F,
      '%JSON%': typeof JSON == 'object' ? JSON : F,
      '%Map%': typeof Map > 'u' ? F : Map,
      '%MapIteratorPrototype%':
        typeof Map > 'u' || !mt || !ue ? F : ue(new Map()[Symbol.iterator]()),
      '%Math%': Math,
      '%Number%': Number,
      '%Object%': Bl,
      '%Object.getOwnPropertyDescriptor%': Ft,
      '%parseFloat%': parseFloat,
      '%parseInt%': parseInt,
      '%Promise%': typeof Promise > 'u' ? F : Promise,
      '%Proxy%': typeof Proxy > 'u' ? F : Proxy,
      '%RangeError%': Fl,
      '%ReferenceError%': Ll,
      '%Reflect%': typeof Reflect > 'u' ? F : Reflect,
      '%RegExp%': RegExp,
      '%Set%': typeof Set > 'u' ? F : Set,
      '%SetIteratorPrototype%':
        typeof Set > 'u' || !mt || !ue ? F : ue(new Set()[Symbol.iterator]()),
      '%SharedArrayBuffer%': typeof SharedArrayBuffer > 'u' ? F : SharedArrayBuffer,
      '%String%': String,
      '%StringIteratorPrototype%': mt && ue ? ue(''[Symbol.iterator]()) : F,
      '%Symbol%': mt ? Symbol : F,
      '%SyntaxError%': ht,
      '%ThrowTypeError%': Yl,
      '%TypedArray%': Kl,
      '%TypeError%': xt,
      '%Uint8Array%': typeof Uint8Array > 'u' ? F : Uint8Array,
      '%Uint8ClampedArray%': typeof Uint8ClampedArray > 'u' ? F : Uint8ClampedArray,
      '%Uint16Array%': typeof Uint16Array > 'u' ? F : Uint16Array,
      '%Uint32Array%': typeof Uint32Array > 'u' ? F : Uint32Array,
      '%URIError%': Nl,
      '%WeakMap%': typeof WeakMap > 'u' ? F : WeakMap,
      '%WeakRef%': typeof WeakRef > 'u' ? F : WeakRef,
      '%WeakSet%': typeof WeakSet > 'u' ? F : WeakSet,
      '%Function.prototype.call%': Lt,
      '%Function.prototype.apply%': Wr,
      '%Object.defineProperty%': Gl,
      '%Object.getPrototypeOf%': Wl,
      '%Math.abs%': Dl,
      '%Math.floor%': Vl,
      '%Math.max%': ql,
      '%Math.min%': Ml,
      '%Math.pow%': zl,
      '%Math.round%': Hl,
      '%Math.sign%': $l,
      '%Reflect.getPrototypeOf%': Xl,
    };
  if (ue)
    try {
      null.error;
    } catch (e) {
      (($r = ue(ue(e))), (Qe['%Error.prototype%'] = $r));
    }
  var $r,
    Ql = Dr(),
    Jl = qr(),
    Zl = zr(),
    eu = function e(t) {
      var a;
      if (t === '%AsyncFunction%') a = Ql() || void 0;
      else if (t === '%GeneratorFunction%') a = Jl() || void 0;
      else if (t === '%AsyncGeneratorFunction%') a = Zl() || void 0;
      else if (t === '%AsyncGenerator%') {
        var n = e('%AsyncGeneratorFunction%');
        n && (a = n.prototype);
      } else if (t === '%AsyncIteratorPrototype%') {
        var s = e('%AsyncGenerator%');
        s && ue && (a = ue(s.prototype));
      }
      return ((Qe[t] = a), a);
    },
    Gr = {
      __proto__: null,
      '%ArrayBufferPrototype%': ['ArrayBuffer', 'prototype'],
      '%ArrayPrototype%': ['Array', 'prototype'],
      '%ArrayProto_entries%': ['Array', 'prototype', 'entries'],
      '%ArrayProto_forEach%': ['Array', 'prototype', 'forEach'],
      '%ArrayProto_keys%': ['Array', 'prototype', 'keys'],
      '%ArrayProto_values%': ['Array', 'prototype', 'values'],
      '%AsyncFunctionPrototype%': ['AsyncFunction', 'prototype'],
      '%AsyncGenerator%': ['AsyncGeneratorFunction', 'prototype'],
      '%AsyncGeneratorPrototype%': ['AsyncGeneratorFunction', 'prototype', 'prototype'],
      '%BooleanPrototype%': ['Boolean', 'prototype'],
      '%DataViewPrototype%': ['DataView', 'prototype'],
      '%DatePrototype%': ['Date', 'prototype'],
      '%ErrorPrototype%': ['Error', 'prototype'],
      '%EvalErrorPrototype%': ['EvalError', 'prototype'],
      '%Float32ArrayPrototype%': ['Float32Array', 'prototype'],
      '%Float64ArrayPrototype%': ['Float64Array', 'prototype'],
      '%FunctionPrototype%': ['Function', 'prototype'],
      '%Generator%': ['GeneratorFunction', 'prototype'],
      '%GeneratorPrototype%': ['GeneratorFunction', 'prototype', 'prototype'],
      '%Int8ArrayPrototype%': ['Int8Array', 'prototype'],
      '%Int16ArrayPrototype%': ['Int16Array', 'prototype'],
      '%Int32ArrayPrototype%': ['Int32Array', 'prototype'],
      '%JSONParse%': ['JSON', 'parse'],
      '%JSONStringify%': ['JSON', 'stringify'],
      '%MapPrototype%': ['Map', 'prototype'],
      '%NumberPrototype%': ['Number', 'prototype'],
      '%ObjectPrototype%': ['Object', 'prototype'],
      '%ObjProto_toString%': ['Object', 'prototype', 'toString'],
      '%ObjProto_valueOf%': ['Object', 'prototype', 'valueOf'],
      '%PromisePrototype%': ['Promise', 'prototype'],
      '%PromiseProto_then%': ['Promise', 'prototype', 'then'],
      '%Promise_all%': ['Promise', 'all'],
      '%Promise_reject%': ['Promise', 'reject'],
      '%Promise_resolve%': ['Promise', 'resolve'],
      '%RangeErrorPrototype%': ['RangeError', 'prototype'],
      '%ReferenceErrorPrototype%': ['ReferenceError', 'prototype'],
      '%RegExpPrototype%': ['RegExp', 'prototype'],
      '%SetPrototype%': ['Set', 'prototype'],
      '%SharedArrayBufferPrototype%': ['SharedArrayBuffer', 'prototype'],
      '%StringPrototype%': ['String', 'prototype'],
      '%SymbolPrototype%': ['Symbol', 'prototype'],
      '%SyntaxErrorPrototype%': ['SyntaxError', 'prototype'],
      '%TypedArrayPrototype%': ['TypedArray', 'prototype'],
      '%TypeErrorPrototype%': ['TypeError', 'prototype'],
      '%Uint8ArrayPrototype%': ['Uint8Array', 'prototype'],
      '%Uint8ClampedArrayPrototype%': ['Uint8ClampedArray', 'prototype'],
      '%Uint16ArrayPrototype%': ['Uint16Array', 'prototype'],
      '%Uint32ArrayPrototype%': ['Uint32Array', 'prototype'],
      '%URIErrorPrototype%': ['URIError', 'prototype'],
      '%WeakMapPrototype%': ['WeakMap', 'prototype'],
      '%WeakSetPrototype%': ['WeakSet', 'prototype'],
    },
    Nt = kt(),
    Ct = ha(),
    tu = Nt.call(Lt, Array.prototype.concat),
    au = Nt.call(Wr, Array.prototype.splice),
    Yr = Nt.call(Lt, String.prototype.replace),
    ba = Nt.call(Lt, String.prototype.slice),
    nu = Nt.call(Lt, RegExp.prototype.exec),
    su =
      /[^%.[\]]+|\[(?:(-?\d+(?:\.\d+)?)|(["'])((?:(?!\2)[^\\]|\\.)*?)\2)\]|(?=(?:\.|\[\])(?:\.|\[\]|%$))/g,
    ou = /\\(\\)?/g,
    ru = function (t) {
      var a = ba(t, 0, 1),
        n = ba(t, -1);
      if (a === '%' && n !== '%') throw new ht('invalid intrinsic syntax, expected closing `%`');
      if (n === '%' && a !== '%') throw new ht('invalid intrinsic syntax, expected opening `%`');
      var s = [];
      return (
        Yr(t, su, function (o, r, i, c) {
          s[s.length] = i ? Yr(c, ou, '$1') : r || o;
        }),
        s
      );
    },
    iu = function (t, a) {
      var n = t,
        s;
      if ((Ct(Gr, n) && ((s = Gr[n]), (n = '%' + s[0] + '%')), Ct(Qe, n))) {
        var o = Qe[n];
        if ((o === ft && (o = eu(n)), typeof o > 'u' && !a))
          throw new xt('intrinsic ' + t + ' exists, but is not available. Please file an issue!');
        return { alias: s, name: n, value: o };
      }
      throw new ht('intrinsic ' + t + ' does not exist!');
    };
  Xr.exports = function (t, a) {
    if (typeof t != 'string' || t.length === 0)
      throw new xt('intrinsic name must be a non-empty string');
    if (arguments.length > 1 && typeof a != 'boolean')
      throw new xt('"allowMissing" argument must be a boolean');
    if (nu(/^%?[^%]*%?$/, t) === null)
      throw new ht(
        '`%` may not be present anywhere but at the beginning and end of the intrinsic name',
      );
    var n = ru(t),
      s = n.length > 0 ? n[0] : '',
      o = iu('%' + s + '%', a),
      r,
      i = o.value,
      c = !1,
      p = o.alias;
    p && ((s = p[0]), au(n, tu([0, 1], p)));
    for (var l = 1, m = !0; l < n.length; l += 1) {
      var f = n[l],
        x = ba(f, 0, 1),
        S = ba(f, -1);
      if ((x === '"' || x === "'" || x === '`' || S === '"' || S === "'" || S === '`') && x !== S)
        throw new ht('property names with quotes must have matching quotes');
      if (((f === 'constructor' || !m) && (c = !0), (s += '.' + f), (r = '%' + s + '%'), Ct(Qe, r)))
        i = Qe[r];
      else if (i != null) {
        if (!(f in i)) {
          if (!a)
            throw new xt('base intrinsic for ' + t + ' exists, but the property is not available.');
          return;
        }
        if (Ft && l + 1 >= n.length) {
          var b = Ft(i, f);
          ((m = !!b),
            m && 'get' in b && !('originalValue' in b.get) && !Ct(b.get, 'value')
              ? (i = b.get)
              : (i = i[f]));
        } else ((m = Ct(i, f)), (i = i[f]));
        m && !c && (Qe[r] = i);
      }
    }
    return i;
  };
});
var Jr = _((Sb, Qr) => {
  'use strict';
  var cu = on();
  Qr.exports = function () {
    return cu() && !!Symbol.toStringTag;
  };
});
var ti = _((wb, ei) => {
  'use strict';
  var pu = Kr(),
    Zr = pu('%Object.defineProperty%', !0),
    lu = Jr()(),
    uu = ha(),
    du = da(),
    va = lu ? Symbol.toStringTag : null;
  ei.exports = function (t, a) {
    var n = arguments.length > 2 && !!arguments[2] && arguments[2].force,
      s = arguments.length > 2 && !!arguments[2] && arguments[2].nonConfigurable;
    if ((typeof n < 'u' && typeof n != 'boolean') || (typeof s < 'u' && typeof s != 'boolean'))
      throw new du(
        'if provided, the `overrideIfSet` and `nonConfigurable` options must be booleans',
      );
    va &&
      (n || !uu(t, va)) &&
      (Zr ? Zr(t, va, { configurable: !s, enumerable: !1, value: a, writable: !1 }) : (t[va] = a));
  };
});
var ni = _((Ob, ai) => {
  'use strict';
  ai.exports = function (e, t) {
    return (
      Object.keys(t).forEach(function (a) {
        e[a] = e[a] || t[a];
      }),
      e
    );
  };
});
var ii = _((Ab, ri) => {
  'use strict';
  var xn = no(),
    mu = V('util'),
    dn = V('path'),
    fu = V('http'),
    xu = V('https'),
    hu = V('url').parse,
    bu = V('fs'),
    vu = V('stream').Stream,
    gu = V('crypto'),
    mn = po(),
    yu = _o(),
    Su = ti(),
    He = ha(),
    fn = ni();
  function si(e) {
    return String(e).replace(/\r/g, '%0D').replace(/\n/g, '%0A');
  }
  function oi(e) {
    return si(e).replace(/"/g, '%22');
  }
  function q(e) {
    if (!(this instanceof q)) return new q(e);
    ((this._overheadLength = 0),
      (this._valueLength = 0),
      (this._valuesToMeasure = []),
      xn.call(this),
      (e = e || {}));
    for (var t in e) this[t] = e[t];
  }
  mu.inherits(q, xn);
  q.LINE_BREAK = `\r
`;
  q.DEFAULT_CONTENT_TYPE = 'application/octet-stream';
  q.prototype.append = function (e, t, a) {
    ((a = a || {}), typeof a == 'string' && (a = { filename: a }));
    var n = xn.prototype.append.bind(this);
    if (((typeof t == 'number' || t == null) && (t = String(t)), Array.isArray(t))) {
      this._error(new Error('Arrays are not supported.'));
      return;
    }
    var s = this._multiPartHeader(e, t, a),
      o = this._multiPartFooter();
    (n(s), n(t), n(o), this._trackLength(s, t, a));
  };
  q.prototype._trackLength = function (e, t, a) {
    var n = 0;
    (a.knownLength != null
      ? (n += Number(a.knownLength))
      : Buffer.isBuffer(t)
        ? (n = t.length)
        : typeof t == 'string' && (n = Buffer.byteLength(t)),
      (this._valueLength += n),
      (this._overheadLength += Buffer.byteLength(e) + q.LINE_BREAK.length),
      !(!t || (!t.path && !(t.readable && He(t, 'httpVersion')) && !(t instanceof vu))) &&
        (a.knownLength || this._valuesToMeasure.push(t)));
  };
  q.prototype._lengthRetriever = function (e, t) {
    He(e, 'fd')
      ? e.end != null && e.end != 1 / 0 && e.start != null
        ? t(null, e.end + 1 - (e.start ? e.start : 0))
        : bu.stat(e.path, function (a, n) {
            if (a) {
              t(a);
              return;
            }
            var s = n.size - (e.start ? e.start : 0);
            t(null, s);
          })
      : He(e, 'httpVersion')
        ? t(null, Number(e.headers['content-length']))
        : He(e, 'httpModule')
          ? (e.on('response', function (a) {
              (e.pause(), t(null, Number(a.headers['content-length'])));
            }),
            e.resume())
          : t('Unknown stream');
  };
  q.prototype._multiPartHeader = function (e, t, a) {
    if (typeof a.header == 'string') return a.header;
    var n = this._getContentDisposition(t, a),
      s = this._getContentType(t, a),
      o = '',
      r = {
        'Content-Disposition': ['form-data', 'name="' + oi(e) + '"'].concat(n || []),
        'Content-Type': [].concat(s || []),
      };
    typeof a.header == 'object' && fn(r, a.header);
    var i;
    for (var c in r)
      if (He(r, c)) {
        if (((i = r[c]), i == null)) continue;
        (Array.isArray(i) || (i = [i]),
          i.length && (o += si(c + ': ' + i.join('; ')) + q.LINE_BREAK));
      }
    return '--' + this.getBoundary() + q.LINE_BREAK + o + q.LINE_BREAK;
  };
  q.prototype._getContentDisposition = function (e, t) {
    var a;
    if (
      (typeof t.filepath == 'string'
        ? (a = dn.normalize(t.filepath).replace(/\\/g, '/'))
        : t.filename || (e && (e.name || e.path))
          ? (a = dn.basename(t.filename || (e && (e.name || e.path))))
          : e &&
            e.readable &&
            He(e, 'httpVersion') &&
            (a = dn.basename(e.client._httpMessage.path || '')),
      a)
    )
      return 'filename="' + oi(a) + '"';
  };
  q.prototype._getContentType = function (e, t) {
    var a = t.contentType;
    return (
      !a && e && e.name && (a = mn.lookup(e.name)),
      !a && e && e.path && (a = mn.lookup(e.path)),
      !a && e && e.readable && He(e, 'httpVersion') && (a = e.headers['content-type']),
      !a && (t.filepath || t.filename) && (a = mn.lookup(t.filepath || t.filename)),
      !a && e && typeof e == 'object' && (a = q.DEFAULT_CONTENT_TYPE),
      a
    );
  };
  q.prototype._multiPartFooter = function () {
    return function (e) {
      var t = q.LINE_BREAK,
        a = this._streams.length === 0;
      (a && (t += this._lastBoundary()), e(t));
    }.bind(this);
  };
  q.prototype._lastBoundary = function () {
    return '--' + this.getBoundary() + '--' + q.LINE_BREAK;
  };
  q.prototype.getHeaders = function (e) {
    var t,
      a = { 'content-type': 'multipart/form-data; boundary=' + this.getBoundary() };
    for (t in e) He(e, t) && (a[t.toLowerCase()] = e[t]);
    return a;
  };
  q.prototype.setBoundary = function (e) {
    if (typeof e != 'string') throw new TypeError('FormData boundary must be a string');
    this._boundary = e;
  };
  q.prototype.getBoundary = function () {
    return (this._boundary || this._generateBoundary(), this._boundary);
  };
  q.prototype.getBuffer = function () {
    for (
      var e = new Buffer.alloc(0), t = this.getBoundary(), a = 0, n = this._streams.length;
      a < n;
      a++
    )
      typeof this._streams[a] != 'function' &&
        (Buffer.isBuffer(this._streams[a])
          ? (e = Buffer.concat([e, this._streams[a]]))
          : (e = Buffer.concat([e, Buffer.from(this._streams[a])])),
        (typeof this._streams[a] != 'string' ||
          this._streams[a].substring(2, t.length + 2) !== t) &&
          (e = Buffer.concat([e, Buffer.from(q.LINE_BREAK)])));
    return Buffer.concat([e, Buffer.from(this._lastBoundary())]);
  };
  q.prototype._generateBoundary = function () {
    this._boundary = '--------------------------' + gu.randomBytes(12).toString('hex');
  };
  q.prototype.getLengthSync = function () {
    var e = this._overheadLength + this._valueLength;
    return (
      this._streams.length && (e += this._lastBoundary().length),
      this.hasKnownLength() ||
        this._error(new Error('Cannot calculate proper length in synchronous way.')),
      e
    );
  };
  q.prototype.hasKnownLength = function () {
    var e = !0;
    return (this._valuesToMeasure.length && (e = !1), e);
  };
  q.prototype.getLength = function (e) {
    var t = this._overheadLength + this._valueLength;
    if (
      (this._streams.length && (t += this._lastBoundary().length), !this._valuesToMeasure.length)
    ) {
      process.nextTick(e.bind(this, null, t));
      return;
    }
    yu.parallel(this._valuesToMeasure, this._lengthRetriever, function (a, n) {
      if (a) {
        e(a);
        return;
      }
      (n.forEach(function (s) {
        t += s;
      }),
        e(null, t));
    });
  };
  q.prototype.submit = function (e, t) {
    var a,
      n,
      s = { method: 'post' };
    return (
      typeof e == 'string'
        ? ((e = hu(e)),
          (n = fn({ port: e.port, path: e.pathname, host: e.hostname, protocol: e.protocol }, s)))
        : ((n = fn(e, s)), n.port || (n.port = n.protocol === 'https:' ? 443 : 80)),
      (n.headers = this.getHeaders(e.headers)),
      n.protocol === 'https:' ? (a = xu.request(n)) : (a = fu.request(n)),
      this.getLength(
        function (o, r) {
          if (o && o !== 'Unknown stream') {
            this._error(o);
            return;
          }
          if ((r && a.setHeader('Content-Length', r), this.pipe(a), t)) {
            var i,
              c = function (p, l) {
                return (
                  a.removeListener('error', c),
                  a.removeListener('response', i),
                  t.call(this, p, l)
                );
              };
            ((i = c.bind(this, null)), a.on('error', c), a.on('response', i));
          }
        }.bind(this),
      ),
      a
    );
  };
  q.prototype._error = function (e) {
    this.error || ((this.error = e), this.pause(), this.emit('error', e));
  };
  q.prototype.toString = function () {
    return '[object FormData]';
  };
  Su(q.prototype, 'FormData');
  ri.exports = q;
});
var pi = _((Pb, ci) => {
  var bt = 1e3,
    vt = bt * 60,
    gt = vt * 60,
    Je = gt * 24,
    wu = Je * 7,
    Ou = Je * 365.25;
  ci.exports = function (e, t) {
    t = t || {};
    var a = typeof e;
    if (a === 'string' && e.length > 0) return Au(e);
    if (a === 'number' && isFinite(e)) return t.long ? Eu(e) : Pu(e);
    throw new Error('val is not a non-empty string or a valid number. val=' + JSON.stringify(e));
  };
  function Au(e) {
    if (((e = String(e)), !(e.length > 100))) {
      var t =
        /^(-?(?:\d+)?\.?\d+) *(milliseconds?|msecs?|ms|seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h|days?|d|weeks?|w|years?|yrs?|y)?$/i.exec(
          e,
        );
      if (t) {
        var a = parseFloat(t[1]),
          n = (t[2] || 'ms').toLowerCase();
        switch (n) {
          case 'years':
          case 'year':
          case 'yrs':
          case 'yr':
          case 'y':
            return a * Ou;
          case 'weeks':
          case 'week':
          case 'w':
            return a * wu;
          case 'days':
          case 'day':
          case 'd':
            return a * Je;
          case 'hours':
          case 'hour':
          case 'hrs':
          case 'hr':
          case 'h':
            return a * gt;
          case 'minutes':
          case 'minute':
          case 'mins':
          case 'min':
          case 'm':
            return a * vt;
          case 'seconds':
          case 'second':
          case 'secs':
          case 'sec':
          case 's':
            return a * bt;
          case 'milliseconds':
          case 'millisecond':
          case 'msecs':
          case 'msec':
          case 'ms':
            return a;
          default:
            return;
        }
      }
    }
  }
  function Pu(e) {
    var t = Math.abs(e);
    return t >= Je
      ? Math.round(e / Je) + 'd'
      : t >= gt
        ? Math.round(e / gt) + 'h'
        : t >= vt
          ? Math.round(e / vt) + 'm'
          : t >= bt
            ? Math.round(e / bt) + 's'
            : e + 'ms';
  }
  function Eu(e) {
    var t = Math.abs(e);
    return t >= Je
      ? ga(e, t, Je, 'day')
      : t >= gt
        ? ga(e, t, gt, 'hour')
        : t >= vt
          ? ga(e, t, vt, 'minute')
          : t >= bt
            ? ga(e, t, bt, 'second')
            : e + ' ms';
  }
  function ga(e, t, a, n) {
    var s = t >= a * 1.5;
    return Math.round(e / a) + ' ' + n + (s ? 's' : '');
  }
});
var hn = _((Eb, li) => {
  function _u(e) {
    ((a.debug = a),
      (a.default = a),
      (a.coerce = c),
      (a.disable = r),
      (a.enable = s),
      (a.enabled = i),
      (a.humanize = pi()),
      (a.destroy = p),
      Object.keys(e).forEach((l) => {
        a[l] = e[l];
      }),
      (a.names = []),
      (a.skips = []),
      (a.formatters = {}));
    function t(l) {
      let m = 0;
      for (let f = 0; f < l.length; f++) ((m = (m << 5) - m + l.charCodeAt(f)), (m |= 0));
      return a.colors[Math.abs(m) % a.colors.length];
    }
    a.selectColor = t;
    function a(l) {
      let m,
        f = null,
        x,
        S;
      function b(...w) {
        if (!b.enabled) return;
        let E = b,
          P = Number(new Date()),
          g = P - (m || P);
        ((E.diff = g),
          (E.prev = m),
          (E.curr = P),
          (m = P),
          (w[0] = a.coerce(w[0])),
          typeof w[0] != 'string' && w.unshift('%O'));
        let v = 0;
        ((w[0] = w[0].replace(/%([a-zA-Z%])/g, (j, k) => {
          if (j === '%%') return '%';
          v++;
          let B = a.formatters[k];
          if (typeof B == 'function') {
            let N = w[v];
            ((j = B.call(E, N)), w.splice(v, 1), v--);
          }
          return j;
        })),
          a.formatArgs.call(E, w),
          (E.log || a.log).apply(E, w));
      }
      return (
        (b.namespace = l),
        (b.useColors = a.useColors()),
        (b.color = a.selectColor(l)),
        (b.extend = n),
        (b.destroy = a.destroy),
        Object.defineProperty(b, 'enabled', {
          enumerable: !0,
          configurable: !1,
          get: () =>
            f !== null ? f : (x !== a.namespaces && ((x = a.namespaces), (S = a.enabled(l))), S),
          set: (w) => {
            f = w;
          },
        }),
        typeof a.init == 'function' && a.init(b),
        b
      );
    }
    function n(l, m) {
      let f = a(this.namespace + (typeof m > 'u' ? ':' : m) + l);
      return ((f.log = this.log), f);
    }
    function s(l) {
      (a.save(l), (a.namespaces = l), (a.names = []), (a.skips = []));
      let m = (typeof l == 'string' ? l : '')
        .trim()
        .replace(/\s+/g, ',')
        .split(',')
        .filter(Boolean);
      for (let f of m) f[0] === '-' ? a.skips.push(f.slice(1)) : a.names.push(f);
    }
    function o(l, m) {
      let f = 0,
        x = 0,
        S = -1,
        b = 0;
      for (; f < l.length;)
        if (x < m.length && (m[x] === l[f] || m[x] === '*'))
          m[x] === '*' ? ((S = x), (b = f), x++) : (f++, x++);
        else if (S !== -1) ((x = S + 1), b++, (f = b));
        else return !1;
      for (; x < m.length && m[x] === '*';) x++;
      return x === m.length;
    }
    function r() {
      let l = [...a.names, ...a.skips.map((m) => '-' + m)].join(',');
      return (a.enable(''), l);
    }
    function i(l) {
      for (let m of a.skips) if (o(l, m)) return !1;
      for (let m of a.names) if (o(l, m)) return !0;
      return !1;
    }
    function c(l) {
      return l instanceof Error ? l.stack || l.message : l;
    }
    function p() {
      console.warn(
        'Instance method `debug.destroy()` is deprecated and no longer does anything. It will be removed in the next major version of `debug`.',
      );
    }
    return (a.enable(a.load()), a);
  }
  li.exports = _u;
});
var ui = _((Pe, ya) => {
  Pe.formatArgs = Tu;
  Pe.save = ju;
  Pe.load = Uu;
  Pe.useColors = Ru;
  Pe.storage = Iu();
  Pe.destroy = (() => {
    let e = !1;
    return () => {
      e ||
        ((e = !0),
        console.warn(
          'Instance method `debug.destroy()` is deprecated and no longer does anything. It will be removed in the next major version of `debug`.',
        ));
    };
  })();
  Pe.colors = [
    '#0000CC',
    '#0000FF',
    '#0033CC',
    '#0033FF',
    '#0066CC',
    '#0066FF',
    '#0099CC',
    '#0099FF',
    '#00CC00',
    '#00CC33',
    '#00CC66',
    '#00CC99',
    '#00CCCC',
    '#00CCFF',
    '#3300CC',
    '#3300FF',
    '#3333CC',
    '#3333FF',
    '#3366CC',
    '#3366FF',
    '#3399CC',
    '#3399FF',
    '#33CC00',
    '#33CC33',
    '#33CC66',
    '#33CC99',
    '#33CCCC',
    '#33CCFF',
    '#6600CC',
    '#6600FF',
    '#6633CC',
    '#6633FF',
    '#66CC00',
    '#66CC33',
    '#9900CC',
    '#9900FF',
    '#9933CC',
    '#9933FF',
    '#99CC00',
    '#99CC33',
    '#CC0000',
    '#CC0033',
    '#CC0066',
    '#CC0099',
    '#CC00CC',
    '#CC00FF',
    '#CC3300',
    '#CC3333',
    '#CC3366',
    '#CC3399',
    '#CC33CC',
    '#CC33FF',
    '#CC6600',
    '#CC6633',
    '#CC9900',
    '#CC9933',
    '#CCCC00',
    '#CCCC33',
    '#FF0000',
    '#FF0033',
    '#FF0066',
    '#FF0099',
    '#FF00CC',
    '#FF00FF',
    '#FF3300',
    '#FF3333',
    '#FF3366',
    '#FF3399',
    '#FF33CC',
    '#FF33FF',
    '#FF6600',
    '#FF6633',
    '#FF9900',
    '#FF9933',
    '#FFCC00',
    '#FFCC33',
  ];
  function Ru() {
    if (
      typeof window < 'u' &&
      window.process &&
      (window.process.type === 'renderer' || window.process.__nwjs)
    )
      return !0;
    if (
      typeof navigator < 'u' &&
      navigator.userAgent &&
      navigator.userAgent.toLowerCase().match(/(edge|trident)\/(\d+)/)
    )
      return !1;
    let e;
    return (
      (typeof document < 'u' &&
        document.documentElement &&
        document.documentElement.style &&
        document.documentElement.style.WebkitAppearance) ||
      (typeof window < 'u' &&
        window.console &&
        (window.console.firebug || (window.console.exception && window.console.table))) ||
      (typeof navigator < 'u' &&
        navigator.userAgent &&
        (e = navigator.userAgent.toLowerCase().match(/firefox\/(\d+)/)) &&
        parseInt(e[1], 10) >= 31) ||
      (typeof navigator < 'u' &&
        navigator.userAgent &&
        navigator.userAgent.toLowerCase().match(/applewebkit\/(\d+)/))
    );
  }
  function Tu(e) {
    if (
      ((e[0] =
        (this.useColors ? '%c' : '') +
        this.namespace +
        (this.useColors ? ' %c' : ' ') +
        e[0] +
        (this.useColors ? '%c ' : ' ') +
        '+' +
        ya.exports.humanize(this.diff)),
      !this.useColors)
    )
      return;
    let t = 'color: ' + this.color;
    e.splice(1, 0, t, 'color: inherit');
    let a = 0,
      n = 0;
    (e[0].replace(/%[a-zA-Z%]/g, (s) => {
      s !== '%%' && (a++, s === '%c' && (n = a));
    }),
      e.splice(n, 0, t));
  }
  Pe.log = console.debug || console.log || (() => {});
  function ju(e) {
    try {
      e ? Pe.storage.setItem('debug', e) : Pe.storage.removeItem('debug');
    } catch {}
  }
  function Uu() {
    let e;
    try {
      e = Pe.storage.getItem('debug') || Pe.storage.getItem('DEBUG');
    } catch {}
    return (!e && typeof process < 'u' && 'env' in process && (e = process.env.DEBUG), e);
  }
  function Iu() {
    try {
      return localStorage;
    } catch {}
  }
  ya.exports = hn()(Pe);
  var { formatters: Bu } = ya.exports;
  Bu.j = function (e) {
    try {
      return JSON.stringify(e);
    } catch (t) {
      return '[UnexpectedJSONParseError]: ' + t.message;
    }
  };
});
var mi = _((de, wa) => {
  var ku = V('tty'),
    Sa = V('util');
  de.init = qu;
  de.log = Nu;
  de.formatArgs = Fu;
  de.save = Du;
  de.load = Vu;
  de.useColors = Cu;
  de.destroy = Sa.deprecate(
    () => {},
    'Instance method `debug.destroy()` is deprecated and no longer does anything. It will be removed in the next major version of `debug`.',
  );
  de.colors = [6, 2, 3, 4, 5, 1];
  try {
    let e = V('supports-color');
    e &&
      (e.stderr || e).level >= 2 &&
      (de.colors = [
        20, 21, 26, 27, 32, 33, 38, 39, 40, 41, 42, 43, 44, 45, 56, 57, 62, 63, 68, 69, 74, 75, 76,
        77, 78, 79, 80, 81, 92, 93, 98, 99, 112, 113, 128, 129, 134, 135, 148, 149, 160, 161, 162,
        163, 164, 165, 166, 167, 168, 169, 170, 171, 172, 173, 178, 179, 184, 185, 196, 197, 198,
        199, 200, 201, 202, 203, 204, 205, 206, 207, 208, 209, 214, 215, 220, 221,
      ]);
  } catch {}
  de.inspectOpts = Object.keys(process.env)
    .filter((e) => /^debug_/i.test(e))
    .reduce((e, t) => {
      let a = t
          .substring(6)
          .toLowerCase()
          .replace(/_([a-z])/g, (s, o) => o.toUpperCase()),
        n = process.env[t];
      return (
        /^(yes|on|true|enabled)$/i.test(n)
          ? (n = !0)
          : /^(no|off|false|disabled)$/i.test(n)
            ? (n = !1)
            : n === 'null'
              ? (n = null)
              : (n = Number(n)),
        (e[a] = n),
        e
      );
    }, {});
  function Cu() {
    return 'colors' in de.inspectOpts ? !!de.inspectOpts.colors : ku.isatty(process.stderr.fd);
  }
  function Fu(e) {
    let { namespace: t, useColors: a } = this;
    if (a) {
      let n = this.color,
        s = '\x1B[3' + (n < 8 ? n : '8;5;' + n),
        o = `  ${s};1m${t} \x1B[0m`;
      ((e[0] =
        o +
        e[0]
          .split(
            `
`,
          )
          .join(
            `
` + o,
          )),
        e.push(s + 'm+' + wa.exports.humanize(this.diff) + '\x1B[0m'));
    } else e[0] = Lu() + t + ' ' + e[0];
  }
  function Lu() {
    return de.inspectOpts.hideDate ? '' : new Date().toISOString() + ' ';
  }
  function Nu(...e) {
    return process.stderr.write(
      Sa.formatWithOptions(de.inspectOpts, ...e) +
        `
`,
    );
  }
  function Du(e) {
    e ? (process.env.DEBUG = e) : delete process.env.DEBUG;
  }
  function Vu() {
    return process.env.DEBUG;
  }
  function qu(e) {
    e.inspectOpts = {};
    let t = Object.keys(de.inspectOpts);
    for (let a = 0; a < t.length; a++) e.inspectOpts[t[a]] = de.inspectOpts[t[a]];
  }
  wa.exports = hn()(de);
  var { formatters: di } = wa.exports;
  di.o = function (e) {
    return (
      (this.inspectOpts.colors = this.useColors),
      Sa.inspect(e, this.inspectOpts)
        .split(
          `
`,
        )
        .map((t) => t.trim())
        .join(' ')
    );
  };
  di.O = function (e) {
    return ((this.inspectOpts.colors = this.useColors), Sa.inspect(e, this.inspectOpts));
  };
});
var Dt = _((_b, bn) => {
  typeof process > 'u' || process.type === 'renderer' || process.browser === !0 || process.__nwjs
    ? (bn.exports = ui())
    : (bn.exports = mi());
});
var fi = _((vn) => {
  'use strict';
  Object.defineProperty(vn, '__esModule', { value: !0 });
  function Mu(e) {
    return function (t, a) {
      return new Promise((n, s) => {
        e.call(this, t, a, (o, r) => {
          o ? s(o) : n(r);
        });
      });
    };
  }
  vn.default = Mu;
});
var bi = _((yn, hi) => {
  'use strict';
  var xi =
      (yn && yn.__importDefault) ||
      function (e) {
        return e && e.__esModule ? e : { default: e };
      },
    zu = V('events'),
    Hu = xi(Dt()),
    $u = xi(fi()),
    Vt = Hu.default('agent-base');
  function Gu(e) {
    return !!e && typeof e.addRequest == 'function';
  }
  function gn() {
    let { stack: e } = new Error();
    return typeof e != 'string'
      ? !1
      : e
          .split(
            `
`,
          )
          .some((t) => t.indexOf('(https.js:') !== -1 || t.indexOf('node:https:') !== -1);
  }
  function Oa(e, t) {
    return new Oa.Agent(e, t);
  }
  (function (e) {
    class t extends zu.EventEmitter {
      constructor(n, s) {
        super();
        let o = s;
        (typeof n == 'function' ? (this.callback = n) : n && (o = n),
          (this.timeout = null),
          o && typeof o.timeout == 'number' && (this.timeout = o.timeout),
          (this.maxFreeSockets = 1),
          (this.maxSockets = 1),
          (this.maxTotalSockets = 1 / 0),
          (this.sockets = {}),
          (this.freeSockets = {}),
          (this.requests = {}),
          (this.options = {}));
      }
      get defaultPort() {
        return typeof this.explicitDefaultPort == 'number'
          ? this.explicitDefaultPort
          : gn()
            ? 443
            : 80;
      }
      set defaultPort(n) {
        this.explicitDefaultPort = n;
      }
      get protocol() {
        return typeof this.explicitProtocol == 'string'
          ? this.explicitProtocol
          : gn()
            ? 'https:'
            : 'http:';
      }
      set protocol(n) {
        this.explicitProtocol = n;
      }
      callback(n, s, o) {
        throw new Error(
          '"agent-base" has no default implementation, you must subclass and override `callback()`',
        );
      }
      addRequest(n, s) {
        let o = Object.assign({}, s);
        (typeof o.secureEndpoint != 'boolean' && (o.secureEndpoint = gn()),
          o.host == null && (o.host = 'localhost'),
          o.port == null && (o.port = o.secureEndpoint ? 443 : 80),
          o.protocol == null && (o.protocol = o.secureEndpoint ? 'https:' : 'http:'),
          o.host && o.path && delete o.path,
          delete o.agent,
          delete o.hostname,
          delete o._defaultAgent,
          delete o.defaultPort,
          delete o.createConnection,
          (n._last = !0),
          (n.shouldKeepAlive = !1));
        let r = !1,
          i = null,
          c = o.timeout || this.timeout,
          p = (x) => {
            n._hadError || (n.emit('error', x), (n._hadError = !0));
          },
          l = () => {
            ((i = null), (r = !0));
            let x = new Error(`A "socket" was not created for HTTP request before ${c}ms`);
            ((x.code = 'ETIMEOUT'), p(x));
          },
          m = (x) => {
            r || (i !== null && (clearTimeout(i), (i = null)), p(x));
          },
          f = (x) => {
            if (r) return;
            if ((i != null && (clearTimeout(i), (i = null)), Gu(x))) {
              (Vt('Callback returned another Agent instance %o', x.constructor.name),
                x.addRequest(n, o));
              return;
            }
            if (x) {
              (x.once('free', () => {
                this.freeSocket(x, o);
              }),
                n.onSocket(x));
              return;
            }
            let S = new Error(
              `no Duplex stream was returned to agent-base for \`${n.method} ${n.path}\``,
            );
            p(S);
          };
        if (typeof this.callback != 'function') {
          p(new Error('`callback` is not defined'));
          return;
        }
        (this.promisifiedCallback ||
          (this.callback.length >= 3
            ? (Vt('Converting legacy callback function to promise'),
              (this.promisifiedCallback = $u.default(this.callback)))
            : (this.promisifiedCallback = this.callback)),
          typeof c == 'number' && c > 0 && (i = setTimeout(l, c)),
          'port' in o && typeof o.port != 'number' && (o.port = Number(o.port)));
        try {
          (Vt('Resolving socket for %o request: %o', o.protocol, `${n.method} ${n.path}`),
            Promise.resolve(this.promisifiedCallback(n, o)).then(f, m));
        } catch (x) {
          Promise.reject(x).catch(m);
        }
      }
      freeSocket(n, s) {
        (Vt('Freeing socket %o %o', n.constructor.name, s), n.destroy());
      }
      destroy() {
        Vt('Destroying agent %o', this.constructor.name);
      }
    }
    ((e.Agent = t), (e.prototype = e.Agent.prototype));
  })(Oa || (Oa = {}));
  hi.exports = Oa;
});
var vi = _((Mt) => {
  'use strict';
  var Yu =
    (Mt && Mt.__importDefault) ||
    function (e) {
      return e && e.__esModule ? e : { default: e };
    };
  Object.defineProperty(Mt, '__esModule', { value: !0 });
  var Wu = Yu(Dt()),
    qt = Wu.default('https-proxy-agent:parse-proxy-response');
  function Xu(e) {
    return new Promise((t, a) => {
      let n = 0,
        s = [];
      function o() {
        let m = e.read();
        m ? l(m) : e.once('readable', o);
      }
      function r() {
        (e.removeListener('end', c),
          e.removeListener('error', p),
          e.removeListener('close', i),
          e.removeListener('readable', o));
      }
      function i(m) {
        qt('onclose had error %o', m);
      }
      function c() {
        qt('onend');
      }
      function p(m) {
        (r(), qt('onerror %o', m), a(m));
      }
      function l(m) {
        (s.push(m), (n += m.length));
        let f = Buffer.concat(s, n);
        if (
          f.indexOf(`\r
\r
`) === -1
        ) {
          (qt('have not received end of HTTP headers yet...'), o());
          return;
        }
        let S = f.toString(
            'ascii',
            0,
            f.indexOf(`\r
`),
          ),
          b = +S.split(' ')[1];
        (qt('got proxy server response: %o', S), t({ statusCode: b, buffered: f }));
      }
      (e.on('error', p), e.on('close', i), e.on('end', c), o());
    });
  }
  Mt.default = Xu;
});
var Si = _((Ze) => {
  'use strict';
  var Ku =
      (Ze && Ze.__awaiter) ||
      function (e, t, a, n) {
        function s(o) {
          return o instanceof a
            ? o
            : new a(function (r) {
                r(o);
              });
        }
        return new (a || (a = Promise))(function (o, r) {
          function i(l) {
            try {
              p(n.next(l));
            } catch (m) {
              r(m);
            }
          }
          function c(l) {
            try {
              p(n.throw(l));
            } catch (m) {
              r(m);
            }
          }
          function p(l) {
            l.done ? o(l.value) : s(l.value).then(i, c);
          }
          p((n = n.apply(e, t || [])).next());
        });
      },
    yt =
      (Ze && Ze.__importDefault) ||
      function (e) {
        return e && e.__esModule ? e : { default: e };
      };
  Object.defineProperty(Ze, '__esModule', { value: !0 });
  var gi = yt(V('net')),
    yi = yt(V('tls')),
    Qu = yt(V('url')),
    Ju = yt(V('assert')),
    Zu = yt(Dt()),
    ed = bi(),
    td = yt(vi()),
    zt = Zu.default('https-proxy-agent:agent'),
    Sn = class extends ed.Agent {
      constructor(t) {
        let a;
        if ((typeof t == 'string' ? (a = Qu.default.parse(t)) : (a = t), !a))
          throw new Error('an HTTP(S) proxy server `host` and `port` must be specified!');
        (zt('creating new HttpsProxyAgent instance: %o', a), super(a));
        let n = Object.assign({}, a);
        ((this.secureProxy = a.secureProxy || od(n.protocol)),
          (n.host = n.hostname || n.host),
          typeof n.port == 'string' && (n.port = parseInt(n.port, 10)),
          !n.port && n.host && (n.port = this.secureProxy ? 443 : 80),
          this.secureProxy && !('ALPNProtocols' in n) && (n.ALPNProtocols = ['http/1.1']),
          n.host && n.path && (delete n.path, delete n.pathname),
          (this.proxy = n));
      }
      callback(t, a) {
        return Ku(this, void 0, void 0, function* () {
          let { proxy: n, secureProxy: s } = this,
            o;
          s
            ? (zt('Creating `tls.Socket`: %o', n), (o = yi.default.connect(n)))
            : (zt('Creating `net.Socket`: %o', n), (o = gi.default.connect(n)));
          let r = Object.assign({}, n.headers),
            c = `CONNECT ${`${a.host}:${a.port}`} HTTP/1.1\r
`;
          n.auth && (r['Proxy-Authorization'] = `Basic ${Buffer.from(n.auth).toString('base64')}`);
          let { host: p, port: l, secureEndpoint: m } = a;
          (sd(l, m) || (p += `:${l}`), (r.Host = p), (r.Connection = 'close'));
          for (let w of Object.keys(r))
            c += `${w}: ${r[w]}\r
`;
          let f = td.default(o);
          o.write(`${c}\r
`);
          let { statusCode: x, buffered: S } = yield f;
          if (x === 200) {
            if ((t.once('socket', ad), a.secureEndpoint)) {
              zt('Upgrading socket connection to TLS');
              let w = a.servername || a.host;
              return yi.default.connect(
                Object.assign(Object.assign({}, rd(a, 'host', 'hostname', 'path', 'port')), {
                  socket: o,
                  servername: w,
                }),
              );
            }
            return o;
          }
          if (a.secureEndpoint && !nd(x))
            throw (o.destroy(), new Error(`Unexpected proxy CONNECT response status: ${x}`));
          o.destroy();
          let b = new gi.default.Socket({ writable: !1 });
          return (
            (b.readable = !0),
            t.once('socket', (w) => {
              (zt('replaying proxy buffer for failed request'),
                Ju.default(w.listenerCount('data') > 0),
                w.push(S),
                w.push(null));
            }),
            b
          );
        });
      }
    };
  Ze.default = Sn;
  function ad(e) {
    e.resume();
  }
  function nd(e) {
    return e >= 400 && e <= 599;
  }
  function sd(e, t) {
    return !!((!t && e === 80) || (t && e === 443));
  }
  function od(e) {
    return typeof e == 'string' ? /^https:?$/i.test(e) : !1;
  }
  function rd(e, ...t) {
    let a = {},
      n;
    for (n in e) t.includes(n) || (a[n] = e[n]);
    return a;
  }
});
var Oi = _((An, wi) => {
  'use strict';
  var id =
      (An && An.__importDefault) ||
      function (e) {
        return e && e.__esModule ? e : { default: e };
      },
    wn = id(Si());
  function On(e) {
    return new wn.default(e);
  }
  (function (e) {
    ((e.HttpsProxyAgent = wn.default), (e.prototype = wn.default.prototype));
  })(On || (On = {}));
  wi.exports = On;
});
var Pi = _((Ub, Ai) => {
  var Ht;
  Ai.exports = function () {
    if (!Ht) {
      try {
        Ht = Dt()('follow-redirects');
      } catch {}
      typeof Ht != 'function' && (Ht = function () {});
    }
    Ht.apply(null, arguments);
  };
});
var ji = _((Ib, Fn) => {
  var Gt = V('url'),
    $t = Gt.URL,
    cd = V('http'),
    pd = V('https'),
    Tn = V('stream').Writable,
    jn = V('assert'),
    Ei = Pi();
  (function () {
    var t = typeof process < 'u',
      a = typeof window < 'u' && typeof document < 'u',
      n = tt(Error.captureStackTrace);
    !t &&
      (a || !n) &&
      console.warn('The follow-redirects package should be excluded from browser builds.');
  })();
  var Un = !1;
  try {
    jn(new $t(''));
  } catch (e) {
    Un = e.code === 'ERR_INVALID_URL';
  }
  var ld = ['Authorization', 'Proxy-Authorization', 'Cookie'],
    ud = [
      'auth',
      'host',
      'hostname',
      'href',
      'path',
      'pathname',
      'port',
      'protocol',
      'query',
      'search',
      'hash',
    ],
    In = ['abort', 'aborted', 'connect', 'error', 'socket', 'timeout'],
    Bn = Object.create(null);
  In.forEach(function (e) {
    Bn[e] = function (t, a, n) {
      this._redirectable.emit(e, t, a, n);
    };
  });
  var En = Yt('ERR_INVALID_URL', 'Invalid URL', TypeError),
    _n = Yt('ERR_FR_REDIRECTION_FAILURE', 'Redirected request failed'),
    dd = Yt('ERR_FR_TOO_MANY_REDIRECTS', 'Maximum number of redirects exceeded', _n),
    md = Yt('ERR_FR_MAX_BODY_LENGTH_EXCEEDED', 'Request body larger than maxBodyLength limit'),
    fd = Yt('ERR_STREAM_WRITE_AFTER_END', 'write after end'),
    xd = Tn.prototype.destroy || Ri;
  function Ee(e, t) {
    (Tn.call(this),
      this._sanitizeOptions(e),
      (this._options = e),
      (this._ended = !1),
      (this._ending = !1),
      (this._redirectCount = 0),
      (this._redirects = []),
      (this._requestBodyLength = 0),
      (this._requestBodyBuffers = []),
      t && this.on('response', t));
    var a = this;
    ((this._onNativeResponse = function (n) {
      try {
        a._processResponse(n);
      } catch (s) {
        a.emit('error', s instanceof _n ? s : new _n({ cause: s }));
      }
    }),
      (this._headerFilter = new RegExp(
        '^(?:' + ld.concat(e.sensitiveHeaders).map(yd).join('|') + ')$',
        'i',
      )),
      this._performRequest());
  }
  Ee.prototype = Object.create(Tn.prototype);
  Ee.prototype.abort = function () {
    (Cn(this._currentRequest), this._currentRequest.abort(), this.emit('abort'));
  };
  Ee.prototype.destroy = function (e) {
    return (Cn(this._currentRequest, e), xd.call(this, e), this);
  };
  Ee.prototype.write = function (e, t, a) {
    if (this._ending) throw new fd();
    if (!et(e) && !vd(e)) throw new TypeError('data should be a string, Buffer or Uint8Array');
    if ((tt(t) && ((a = t), (t = null)), e.length === 0)) {
      a && a();
      return;
    }
    this._requestBodyLength + e.length <= this._options.maxBodyLength
      ? ((this._requestBodyLength += e.length),
        this._requestBodyBuffers.push({ data: e, encoding: t }),
        this._currentRequest.write(e, t, a))
      : (this.emit('error', new md()), this.abort());
  };
  Ee.prototype.end = function (e, t, a) {
    if ((tt(e) ? ((a = e), (e = t = null)) : tt(t) && ((a = t), (t = null)), !e))
      ((this._ended = this._ending = !0), this._currentRequest.end(null, null, a));
    else {
      var n = this,
        s = this._currentRequest;
      (this.write(e, t, function () {
        ((n._ended = !0), s.end(null, null, a));
      }),
        (this._ending = !0));
    }
  };
  Ee.prototype.setHeader = function (e, t) {
    ((this._options.headers[e] = t), this._currentRequest.setHeader(e, t));
  };
  Ee.prototype.removeHeader = function (e) {
    (delete this._options.headers[e], this._currentRequest.removeHeader(e));
  };
  Ee.prototype.setTimeout = function (e, t) {
    var a = this;
    function n(r) {
      (r.setTimeout(e),
        r.removeListener('timeout', r.destroy),
        r.addListener('timeout', r.destroy));
    }
    function s(r) {
      (a._timeout && clearTimeout(a._timeout),
        (a._timeout = setTimeout(function () {
          (a.emit('timeout'), o());
        }, e)),
        n(r));
    }
    function o() {
      (a._timeout && (clearTimeout(a._timeout), (a._timeout = null)),
        a.removeListener('abort', o),
        a.removeListener('error', o),
        a.removeListener('response', o),
        a.removeListener('close', o),
        t && a.removeListener('timeout', t),
        a.socket || a._currentRequest.removeListener('socket', s));
    }
    return (
      t && this.on('timeout', t),
      this.socket ? s(this.socket) : this._currentRequest.once('socket', s),
      this.on('socket', n),
      this.on('abort', o),
      this.on('error', o),
      this.on('response', o),
      this.on('close', o),
      this
    );
  };
  ['flushHeaders', 'getHeader', 'setNoDelay', 'setSocketKeepAlive'].forEach(function (e) {
    Ee.prototype[e] = function (t, a) {
      return this._currentRequest[e](t, a);
    };
  });
  ['aborted', 'connection', 'socket'].forEach(function (e) {
    Object.defineProperty(Ee.prototype, e, {
      get: function () {
        return this._currentRequest[e];
      },
    });
  });
  Ee.prototype._sanitizeOptions = function (e) {
    if (!e.headers) e.headers = {};
    else if (Array.isArray(e.headers)) {
      var t = e.headers;
      e.headers = {};
      for (var a = 0; a < t.length; a += 2) e.headers[t[a]] = t[a + 1];
    }
    if (
      (Array.isArray(e.sensitiveHeaders) || (e.sensitiveHeaders = []),
      e.host && (e.hostname || (e.hostname = e.host), delete e.host),
      !e.pathname && e.path)
    ) {
      var n = e.path.indexOf('?');
      n < 0
        ? (e.pathname = e.path)
        : ((e.pathname = e.path.substring(0, n)), (e.search = e.path.substring(n)));
    }
  };
  Ee.prototype._performRequest = function () {
    var e = this._options.protocol,
      t = this._options.nativeProtocols[e];
    if (!t) throw new TypeError('Unsupported protocol ' + e);
    if (this._options.agents) {
      var a = e.slice(0, -1);
      this._options.agent = this._options.agents[a];
    }
    var n = (this._currentRequest = t.request(this._options, this._onNativeResponse));
    n._redirectable = this;
    for (var s of In) n.on(s, Bn[s]);
    if (
      ((this._currentUrl = /^\//.test(this._options.path)
        ? Gt.format(this._options)
        : this._options.path),
      this._isRedirect)
    ) {
      var o = 0,
        r = this,
        i = this._requestBodyBuffers;
      (function c(p) {
        if (n === r._currentRequest)
          if (p) r.emit('error', p);
          else if (o < i.length) {
            var l = i[o++];
            n.finished || n.write(l.data, l.encoding, c);
          } else r._ended && n.end();
      })();
    }
  };
  Ee.prototype._processResponse = function (e) {
    var t = e.statusCode;
    this._options.trackRedirects &&
      this._redirects.push({ url: this._currentUrl, headers: e.headers, statusCode: t });
    var a = e.headers.location;
    if (!a || this._options.followRedirects === !1 || t < 300 || t >= 400) {
      ((e.responseUrl = this._currentUrl),
        (e.redirects = this._redirects),
        this.emit('response', e),
        (this._requestBodyBuffers = []));
      return;
    }
    if ((Cn(this._currentRequest), e.destroy(), ++this._redirectCount > this._options.maxRedirects))
      throw new dd();
    var n,
      s = this._options.beforeRedirect;
    s && (n = Object.assign({ Host: e.req.getHeader('host') }, this._options.headers));
    var o = this._options.method;
    (((t === 301 || t === 302) && this._options.method === 'POST') ||
      (t === 303 && !/^(?:GET|HEAD)$/.test(this._options.method))) &&
      ((this._options.method = 'GET'),
      (this._requestBodyBuffers = []),
      Pn(/^content-/i, this._options.headers));
    var r = Pn(/^host$/i, this._options.headers),
      i = kn(this._currentUrl),
      c = r || i.host,
      p = /^\w+:/.test(a) ? this._currentUrl : Gt.format(Object.assign(i, { host: c })),
      l = hd(a, p);
    if (
      (Ei('redirecting to', l.href),
      (this._isRedirect = !0),
      Rn(l, this._options),
      ((l.protocol !== i.protocol && l.protocol !== 'https:') ||
        (l.host !== c && !bd(l.host, c))) &&
        Pn(this._headerFilter, this._options.headers),
      tt(s))
    ) {
      var m = { headers: e.headers, statusCode: t },
        f = { url: p, method: o, headers: n };
      (s(this._options, m, f), this._sanitizeOptions(this._options));
    }
    this._performRequest();
  };
  function _i(e) {
    var t = { maxRedirects: 21, maxBodyLength: 10485760 },
      a = {};
    return (
      Object.keys(e).forEach(function (n) {
        var s = n + ':',
          o = (a[s] = e[n]),
          r = (t[n] = Object.create(o));
        function i(p, l, m) {
          return (
            gd(p)
              ? (p = Rn(p))
              : et(p)
                ? (p = Rn(kn(p)))
                : ((m = l), (l = Ti(p)), (p = { protocol: s })),
            tt(l) && ((m = l), (l = null)),
            (l = Object.assign(
              { maxRedirects: t.maxRedirects, maxBodyLength: t.maxBodyLength },
              p,
              l,
            )),
            (l.nativeProtocols = a),
            !et(l.host) && !et(l.hostname) && (l.hostname = '::1'),
            jn.equal(l.protocol, s, 'protocol mismatch'),
            Ei('options', l),
            new Ee(l, m)
          );
        }
        function c(p, l, m) {
          var f = r.request(p, l, m);
          return (f.end(), f);
        }
        Object.defineProperties(r, {
          request: { value: i, configurable: !0, enumerable: !0, writable: !0 },
          get: { value: c, configurable: !0, enumerable: !0, writable: !0 },
        });
      }),
      t
    );
  }
  function Ri() {}
  function kn(e) {
    var t;
    if (Un) t = new $t(e);
    else if (((t = Ti(Gt.parse(e))), !et(t.protocol))) throw new En({ input: e });
    return t;
  }
  function hd(e, t) {
    return Un ? new $t(e, t) : kn(Gt.resolve(t, e));
  }
  function Ti(e) {
    if (/^\[/.test(e.hostname) && !/^\[[:0-9a-f]+\]$/i.test(e.hostname))
      throw new En({ input: e.href || e });
    if (/^\[/.test(e.host) && !/^\[[:0-9a-f]+\](:\d+)?$/i.test(e.host))
      throw new En({ input: e.href || e });
    return e;
  }
  function Rn(e, t) {
    var a = t || {};
    for (var n of ud) a[n] = e[n];
    return (
      a.hostname.startsWith('[') && (a.hostname = a.hostname.slice(1, -1)),
      a.port !== '' && (a.port = Number(a.port)),
      (a.path = a.search ? a.pathname + a.search : a.pathname),
      a
    );
  }
  function Pn(e, t) {
    var a;
    for (var n in t) e.test(n) && ((a = t[n]), delete t[n]);
    return a === null || typeof a > 'u' ? void 0 : String(a).trim();
  }
  function Yt(e, t, a) {
    function n(s) {
      (tt(Error.captureStackTrace) && Error.captureStackTrace(this, this.constructor),
        Object.assign(this, s || {}),
        (this.code = e),
        (this.message = this.cause ? t + ': ' + this.cause.message : t));
    }
    return (
      (n.prototype = new (a || Error)()),
      Object.defineProperties(n.prototype, {
        constructor: { value: n, enumerable: !1 },
        name: { value: 'Error [' + e + ']', enumerable: !1 },
      }),
      n
    );
  }
  function Cn(e, t) {
    for (var a of In) e.removeListener(a, Bn[a]);
    (e.on('error', Ri), e.destroy(t));
  }
  function bd(e, t) {
    jn(et(e) && et(t));
    var a = e.length - t.length - 1;
    return a > 0 && e[a] === '.' && e.endsWith(t);
  }
  function et(e) {
    return typeof e == 'string' || e instanceof String;
  }
  function tt(e) {
    return typeof e == 'function';
  }
  function vd(e) {
    return typeof e == 'object' && 'length' in e;
  }
  function gd(e) {
    return $t && e instanceof $t;
  }
  function yd(e) {
    return e.replace(/[\^$\\.*+?()[\]{}|]/g, '\\$&');
  }
  Fn.exports = _i({ http: cd, https: pd });
  Fn.exports.wrap = _i;
});
var gs = _((Bb, wp) => {
  'use strict';
  var Ec = ii(),
    Sd = V('crypto'),
    _c = V('url'),
    Rc = Oi(),
    cs = V('http'),
    Da = V('https'),
    Tc = V('http2'),
    ps = V('util'),
    Ea = V('path'),
    wd = ji(),
    Te = V('zlib'),
    ye = V('stream'),
    Od = V('events');
  function ls(e, t) {
    return function () {
      return e.apply(t, arguments);
    };
  }
  var { toString: Ad } = Object.prototype,
    { getPrototypeOf: Ve } = Object,
    { iterator: sa, toStringTag: jc } = Symbol,
    qe = (
      ({ hasOwnProperty: e }) =>
      (t, a) =>
        e.call(t, a)
    )(Object.prototype),
    Uc = (e) =>
      typeof e == 'string' && (e === '__proto__' || e === 'constructor' || e === 'prototype'),
    Va = (e, t, a) => e === Object.prototype || (!a && t === null),
    Pd = (e) => {
      if (!Object.isExtensible(e)) return !1;
      let t = Object.getOwnPropertyNames(e);
      return (
        Object.getOwnPropertySymbols && t.push(...Object.getOwnPropertySymbols(e)),
        t.every((a) => {
          if (Uc(a)) return !1;
          let n = Object.getOwnPropertyDescriptor(e, a);
          return !!n && n.configurable && n.writable === !0;
        })
      );
    },
    us = (e, t) => {
      let a = e,
        n = [];
      for (; a != null;) {
        if (n.indexOf(a) !== -1) return !1;
        n.push(a);
        let s = Ve(a);
        if (Va(a, s, a === e)) return !1;
        if (qe(a, t)) return !0;
        a = s;
      }
      return !1;
    },
    Ed = (e, t) => (e != null && us(e, t) ? e[t] : void 0),
    _d = (e) => {
      if (e == null || (typeof e != 'object' && typeof e != 'function')) return e;
      let t = Ve(e);
      if (t === null && Pd(e)) return e;
      let a = Object.create(null),
        n = Object.create(null),
        s = [],
        o = e;
      for (; o != null && s.indexOf(o) === -1;) {
        s.push(o);
        let r = o === e ? t : Ve(o);
        if (Va(o, r, o === e)) break;
        let i = Object.getOwnPropertyNames(o);
        Object.getOwnPropertySymbols && i.push(...Object.getOwnPropertySymbols(o));
        for (let c of i) Uc(c) || qe(n, c) || ((a[c] = e[c]), (n[c] = !0));
        o = r;
      }
      return a;
    },
    ds = ((e) => (t) => {
      let a = Ad.call(t);
      return e[a] || (e[a] = a.slice(8, -1).toLowerCase());
    })(Object.create(null)),
    je = (e) => ((e = e.toLowerCase()), (t) => ds(t) === e),
    qa = (e) => (t) => typeof t === e,
    { isArray: st } = Array,
    ot = qa('undefined');
  function Et(e) {
    return (
      e !== null &&
      !ot(e) &&
      e.constructor !== null &&
      !ot(e.constructor) &&
      Se(e.constructor.isBuffer) &&
      e.constructor.isBuffer(e)
    );
  }
  var Ic = je('ArrayBuffer');
  function Rd(e) {
    let t;
    return (
      typeof ArrayBuffer < 'u' && ArrayBuffer.isView
        ? (t = ArrayBuffer.isView(e))
        : (t = e && e.buffer && Ic(e.buffer)),
      t
    );
  }
  var Td = qa('string'),
    Se = qa('function'),
    jd = qa('number'),
    _t = (e) => e !== null && typeof e == 'object',
    Ud = (e) => e === !0 || e === !1,
    _a = (e) => {
      if (!_t(e)) return !1;
      let t = Ve(e);
      return (
        (t === null || t === Object.prototype || Ve(t) === null) &&
        (Va(e, t, !0) || (!qe(e, jc) && !qe(e, sa)))
      );
    },
    Id = (e) => {
      if (!_t(e) || Et(e)) return !1;
      try {
        return Object.keys(e).length === 0 && Object.getPrototypeOf(e) === Object.prototype;
      } catch {
        return !1;
      }
    },
    Bd = je('Date'),
    kd = je('File'),
    Cd = (e) => !!(e && typeof e.uri < 'u'),
    Fd = (e) => e && typeof e.getParts < 'u',
    Ld = je('Blob'),
    Nd = je('FileList'),
    Dd = je('Set'),
    Vd = (e) => _t(e) && Se(e.pipe);
  function qd() {
    return typeof globalThis < 'u'
      ? globalThis
      : typeof self < 'u'
        ? self
        : typeof window < 'u'
          ? window
          : typeof global < 'u'
            ? global
            : {};
  }
  var Ui = qd(),
    Ii = typeof Ui.FormData < 'u' ? Ui.FormData : void 0,
    Md = (e) => {
      if (!e) return !1;
      if (Ii && e instanceof Ii) return !0;
      let t = Ve(e);
      if (!t || t === Object.prototype || !Se(e.append)) return !1;
      let a = ds(e);
      return (
        a === 'formdata' ||
        (a === 'object' && Se(e.toString) && e.toString() === '[object FormData]')
      );
    },
    zd = je('URLSearchParams'),
    [Hd, $d, Gd, Yd] = ['ReadableStream', 'Request', 'Response', 'Headers'].map(je),
    Wd = (e) => (e.trim ? e.trim() : e.replace(/^[\s\uFEFF\xA0]+|[\s\uFEFF\xA0]+$/g, ''));
  function oa(e, t, { allOwnKeys: a = !1 } = {}) {
    if (e === null || typeof e > 'u') return;
    let n, s;
    if ((typeof e != 'object' && (e = [e]), st(e)))
      for (n = 0, s = e.length; n < s; n++) t.call(null, e[n], n, e);
    else {
      if (Et(e)) return;
      let o = a ? Object.getOwnPropertyNames(e) : Object.keys(e),
        r = o.length,
        i;
      for (n = 0; n < r; n++) ((i = o[n]), t.call(null, e[i], i, e));
    }
  }
  function Xd(e, t) {
    if (Et(e)) return null;
    t = t.toLowerCase();
    let a = Object.keys(e),
      n = a.length,
      s;
    for (; n-- > 0;) if (((s = a[n]), t === s.toLowerCase())) return s;
    return null;
  }
  var at =
      typeof globalThis < 'u'
        ? globalThis
        : typeof self < 'u'
          ? self
          : typeof window < 'u'
            ? window
            : global,
    Bc = (e) => !ot(e) && e !== at;
  function Kn(...e) {
    let { caseless: t, skipUndefined: a } = (Bc(this) && this) || {},
      n = {},
      s = t ? Object.create(null) : null,
      o = (r, i) => {
        if (i === '__proto__' || i === 'constructor' || i === 'prototype') return;
        let c = i;
        if (s && typeof i == 'string') {
          let l = i.toLowerCase(),
            m = s[l];
          m !== void 0 && qe(n, m) ? (c = m) : (s[l] = i);
        }
        let p = qe(n, c) ? n[c] : void 0;
        _a(p) && _a(r)
          ? (n[c] = Kn(p, r))
          : _a(r)
            ? (n[c] = Kn({}, r))
            : st(r)
              ? (n[c] = r.slice())
              : (!a || !ot(r)) && (n[c] = r);
      };
    for (let r = 0, i = e.length; r < i; r++) {
      let c = e[r];
      if (!c || Et(c)) continue;
      if (typeof c != 'object' || st(c)) {
        oa(c, o);
        continue;
      }
      let p = Object.keys(c);
      for (let m = 0, f = p.length; m < f; m++) o(c[p[m]], p[m]);
      if (!Object.getOwnPropertySymbols) continue;
      let l = Object.getOwnPropertySymbols(c);
      for (let m = 0; m < l.length; m++) {
        let f = l[m];
        im.call(c, f) && o(c[f], f);
      }
    }
    return n;
  }
  var Kd = (e, t, a, { allOwnKeys: n } = {}) => (
      oa(
        t,
        (s, o) => {
          a && Se(s)
            ? Object.defineProperty(e, o, {
                __proto__: null,
                value: ls(s, a),
                writable: !0,
                enumerable: !0,
                configurable: !0,
              })
            : Object.defineProperty(e, o, {
                __proto__: null,
                value: s,
                writable: !0,
                enumerable: !0,
                configurable: !0,
              });
        },
        { allOwnKeys: n },
      ),
      e
    ),
    Qd = (e) => (e.charCodeAt(0) === 65279 && (e = e.slice(1)), e),
    Jd = (e, t, a, n) => {
      ((e.prototype = Object.create(t.prototype, n)),
        Object.defineProperty(e.prototype, 'constructor', {
          __proto__: null,
          value: e,
          writable: !0,
          enumerable: !1,
          configurable: !0,
        }),
        Object.defineProperty(e, 'super', { __proto__: null, value: t.prototype }),
        a && Object.assign(e.prototype, a));
    },
    Zd = (e, t, a, n) => {
      let s,
        o,
        r,
        i = {};
      if (((t = t || {}), e == null)) return t;
      do {
        for (s = Object.getOwnPropertyNames(e), o = s.length; o-- > 0;)
          ((r = s[o]), (!n || n(r, e, t)) && !i[r] && ((t[r] = e[r]), (i[r] = !0)));
        e = a !== !1 && Ve(e);
      } while (e && (!a || a(e, t)) && e !== Object.prototype);
      return t;
    },
    em = (e, t, a) => {
      ((e = String(e)), (a === void 0 || a > e.length) && (a = e.length), (a -= t.length));
      let n = e.indexOf(t, a);
      return n !== -1 && n === a;
    },
    tm = (e) => {
      if (!e) return null;
      if (st(e)) return e;
      let t = e.length;
      if (!Number.isSafeInteger(t) || t < 0 || t > 4294967295) return null;
      let a = new Set(),
        n = new Set(),
        s = e;
      for (; s != null && a.size < t;) {
        if (n.has(s)) return null;
        n.add(s);
        let r = Ve(s);
        if (Va(s, r, s === e)) break;
        (Object.getOwnPropertyNames(s).forEach((i) => {
          let c = +i;
          Number.isInteger(c) && c >= 0 && c < t && String(c) === i && qe(s, i) && a.add(c);
        }),
          (s = r));
      }
      if (a.size !== t) return null;
      let o = new Array(t);
      for (; t-- > 0;) o[t] = e[t];
      return o;
    },
    am = (
      (e) => (t) =>
        e && t instanceof e
    )(typeof Uint8Array < 'u' && Ve(Uint8Array)),
    nm = (e, t) => {
      let n = (e && e[sa]).call(e),
        s;
      for (; (s = n.next()) && !s.done;) {
        let o = s.value;
        t.call(e, o[0], o[1]);
      }
    },
    sm = (e, t) => {
      let a,
        n = [];
      for (; (a = e.exec(t)) !== null;) n.push(a);
      return n;
    },
    om = je('HTMLFormElement'),
    rm = (e) =>
      e.toLowerCase().replace(/[-_\s]([a-z\d])(\w*)/g, function (a, n, s) {
        return n.toUpperCase() + s;
      }),
    { propertyIsEnumerable: im } = Object.prototype,
    cm = je('RegExp'),
    kc = (e, t) => {
      let a = Object.getOwnPropertyDescriptors(e),
        n = {};
      (oa(a, (s, o) => {
        let r;
        (r = t(s, o, e)) !== !1 && (n[o] = r || s);
      }),
        Object.defineProperties(e, n));
    },
    pm = (e) => {
      kc(e, (t, a) => {
        if (Se(e) && ['arguments', 'caller', 'callee'].includes(a)) return !1;
        let n = e[a];
        if (Se(n)) {
          if (((t.enumerable = !1), 'writable' in t)) {
            t.writable = !1;
            return;
          }
          t.set ||
            (t.set = () => {
              throw Error("Can not rewrite read-only method '" + a + "'");
            });
        }
      });
    },
    lm = (e, t) => {
      let a = {},
        n = (s) => {
          s.forEach((o) => {
            a[o] = !0;
          });
        };
      return (st(e) ? n(e) : n(String(e).split(t)), a);
    },
    um = () => {},
    dm = (e, t) => (e != null && Number.isFinite((e = +e)) ? e : t);
  function mm(e) {
    return !!(e && Se(e.append) && e[jc] === 'FormData' && e[sa]);
  }
  var fm = (e, t) => {
      let a = new WeakSet(),
        n = Se(t) ? t : null,
        s = (o) => {
          if (_t(o)) {
            if (a.has(o)) return;
            if (Et(o)) return o;
            if (!('toJSON' in o)) {
              a.add(o);
              let r;
              if (Dd(o)) {
                r = [];
                for (let i of o) {
                  let c = s(n ? n(i, void 0) : i);
                  !ot(c) && r.push(c);
                }
              } else
                ((r = st(o) ? [] : {}),
                  oa(o, (i, c) => {
                    let p = s(n ? n(i, c) : i);
                    !ot(p) && (r[c] = p);
                  }));
              return (a.delete(o), r);
            }
          }
          return o;
        };
      return s(e);
    },
    xm = je('AsyncFunction'),
    hm = (e) => e && (_t(e) || Se(e)) && Se(e.then) && Se(e.catch),
    Cc = ((e, t) =>
      e
        ? setImmediate
        : t
          ? ((a, n) => (
              at.addEventListener(
                'message',
                ({ source: s, data: o }) => {
                  s === at && o === a && n.length && n.shift()();
                },
                !1,
              ),
              (s) => {
                (n.push(s), at.postMessage(a, '*'));
              }
            ))(`axios@${Math.random()}`, [])
          : (a) => setTimeout(a))(typeof setImmediate == 'function', Se(at.postMessage)),
    bm =
      typeof queueMicrotask < 'u'
        ? queueMicrotask.bind(at)
        : (typeof process < 'u' && process.nextTick) || Cc,
    Fc = (e) => e != null && Se(e[sa]),
    vm = (e) => e != null && us(e, sa) && Fc(e),
    u = {
      isArray: st,
      isArrayBuffer: Ic,
      isBuffer: Et,
      isFormData: Md,
      isArrayBufferView: Rd,
      isString: Td,
      isNumber: jd,
      isBoolean: Ud,
      isObject: _t,
      isPlainObject: _a,
      isEmptyObject: Id,
      isReadableStream: Hd,
      isRequest: $d,
      isResponse: Gd,
      isHeaders: Yd,
      isUndefined: ot,
      isDate: Bd,
      isFile: kd,
      isReactNativeBlob: Cd,
      isReactNative: Fd,
      isBlob: Ld,
      isRegExp: cm,
      isFunction: Se,
      isStream: Vd,
      isURLSearchParams: zd,
      isTypedArray: am,
      isFileList: Nd,
      forEach: oa,
      merge: Kn,
      extend: Kd,
      trim: Wd,
      stripBOM: Qd,
      inherits: Jd,
      toFlatObject: Zd,
      kindOf: ds,
      kindOfTest: je,
      endsWith: em,
      toArray: tm,
      forEachEntry: nm,
      matchAll: sm,
      isHTMLForm: om,
      hasOwnProperty: qe,
      hasOwnProp: qe,
      hasOwnInPrototypeChain: us,
      getSafeProp: Ed,
      toSafeFlatObject: _d,
      reduceDescriptors: kc,
      freezeMethods: pm,
      toObjectSet: lm,
      toCamelCase: rm,
      noop: um,
      toFiniteNumber: dm,
      findKey: Xd,
      global: at,
      isContextDefined: Bc,
      isSpecCompliantForm: mm,
      toJSONObject: fm,
      isAsyncFn: xm,
      isThenable: hm,
      setImmediate: Cc,
      asap: bm,
      isIterable: Fc,
      isSafeIterable: vm,
    },
    gm = u.toObjectSet([
      'age',
      'authorization',
      'content-length',
      'content-type',
      'etag',
      'expires',
      'from',
      'host',
      'if-modified-since',
      'if-unmodified-since',
      'last-modified',
      'location',
      'max-forwards',
      'proxy-authorization',
      'referer',
      'retry-after',
      'user-agent',
    ]),
    ym = (e) => {
      let t = Object.create(null),
        a,
        n,
        s;
      return (
        e &&
          e
            .split(
              `
`,
            )
            .forEach(function (r) {
              ((s = r.indexOf(':')),
                (a = r.substring(0, s).trim().toLowerCase()),
                (n = r.substring(s + 1).trim()));
              let i = u.hasOwnProp(t, a);
              !a ||
                (i && u.hasOwnProp(gm, a)) ||
                (a === 'set-cookie'
                  ? i
                    ? t[a].push(n)
                    : (t[a] = [n])
                  : (t[a] = i ? t[a] + ', ' + n : n));
            }),
        t
      );
    };
  function Sm(e) {
    let t = 0,
      a = e.length;
    for (; t < a;) {
      let n = e.charCodeAt(t);
      if (n !== 9 && n !== 32) break;
      t += 1;
    }
    for (; a > t;) {
      let n = e.charCodeAt(a - 1);
      if (n !== 9 && n !== 32) break;
      a -= 1;
    }
    return t === 0 && a === e.length ? e : e.slice(t, a);
  }
  var wm = new RegExp('[\\u0000-\\u0008\\u000a-\\u001f\\u007f]+', 'g'),
    Om = new RegExp('[^\\u0009\\u0020-\\u007e\\u0080-\\u00ff]+', 'g');
  function ms(e, t) {
    return u.isArray(e) ? e.map((a) => ms(a, t)) : Sm(String(e).replace(t, ''));
  }
  var Am = (e) => ms(e, wm),
    Pm = (e) => ms(e, Om);
  function fs(e) {
    let t = Object.create(null);
    return (
      u.forEach(e.toJSON(), (a, n) => {
        t[n] = Pm(a);
      }),
      t
    );
  }
  var Bi = Symbol('internals');
  function Wt(e) {
    return e && String(e).trim().toLowerCase();
  }
  function Ra(e) {
    return e === !1 || e == null ? e : u.isArray(e) ? e.map(Ra) : Am(String(e));
  }
  function Em(e) {
    let t = Object.create(null),
      a = /([^\s,;=]+)\s*(?:=\s*([^,;]+))?/g,
      n;
    for (; (n = a.exec(e));) t[n[1]] = n[2];
    return t;
  }
  var _m = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
  function Ln(e) {
    let t = 0,
      a = e.length;
    for (; t < a;) {
      let n = e.charCodeAt(t);
      if (n !== 9 && n !== 32) break;
      t += 1;
    }
    for (; a > t;) {
      let n = e.charCodeAt(a - 1);
      if (n !== 9 && n !== 32) break;
      a -= 1;
    }
    return t === 0 && a === e.length ? e : e.slice(t, a);
  }
  function Rm(e) {
    let t = e.length - 1;
    if (t < 1 || e.charCodeAt(0) !== 34 || e.charCodeAt(t) !== 34) return e;
    let a = '';
    for (let n = 1; n < t; n++) {
      let s = e.charCodeAt(n);
      if (s === 34 || (s === 92 && ((n += 1), n >= t))) return e;
      a += e[n];
    }
    return a;
  }
  function Tm(e) {
    let t = Object.create(null),
      a = String(e),
      n = 0,
      s = !1,
      o = !1;
    function r(i) {
      let c = Ln(a.slice(n, i)),
        p = c.indexOf('=');
      if (p < 1) return;
      let l = Ln(c.slice(0, p));
      if (!_m.test(l)) return;
      let m = l.toLowerCase();
      if (m === '__proto__' || m === 'constructor' || m === 'prototype') return;
      let f = Ln(c.slice(p + 1));
      t[m] = Rm(f);
    }
    for (let i = 0; i < a.length; i++) {
      let c = a.charCodeAt(i);
      s
        ? o
          ? (o = !1)
          : c === 92
            ? (o = !0)
            : c === 34 && (s = !1)
        : c === 34
          ? (s = !0)
          : (c === 44 || c === 59) && (r(i), (n = i + 1));
    }
    return (r(a.length), t);
  }
  var jm = (e) => /^[-_a-zA-Z0-9^`|~,!#$%&'*+.]+$/.test(e.trim()),
    Um = '__Proto__',
    ki = (e) => (e === '__proto__' ? Um : e);
  function Nn(e, t, a, n, s) {
    if (u.isFunction(n)) return n.call(e, t, a);
    if ((s && (t = a), !!u.isString(t))) {
      if (u.isString(n)) return t.indexOf(n) !== -1;
      if (u.isRegExp(n)) return n.test(t);
    }
  }
  function Im(e) {
    return e
      .trim()
      .toLowerCase()
      .replace(/([a-z\d])(\w*)/g, (t, a, n) => a.toUpperCase() + n);
  }
  function Bm(e, t) {
    let a = u.toCamelCase(' ' + t);
    ['get', 'set', 'has'].forEach((n) => {
      Object.defineProperty(e, n + a, {
        __proto__: null,
        value: function (s, o, r) {
          return this[n].call(this, t, s, o, r);
        },
        configurable: !0,
      });
    });
  }
  var Q = class {
    constructor(t) {
      t && this.set(t);
    }
    set(t, a, n) {
      let s = this;
      function o(i, c, p) {
        let l = Wt(c);
        if (!l) return;
        let m = u.findKey(s, l);
        (!m || s[m] === void 0 || p === !0 || (p === void 0 && s[m] !== !1)) &&
          (s[ki(m || c)] = Ra(i));
      }
      let r = (i, c) => u.forEach(i, (p, l) => o(p, l, c));
      if (u.isPlainObject(t) || t instanceof this.constructor) r(t, a);
      else if (u.isString(t) && (t = t.trim()) && !jm(t)) r(ym(t), a);
      else if (u.isObject(t) && u.isSafeIterable(t)) {
        let i = Object.create(null),
          c,
          p;
        for (let l of t) {
          if (!u.isArray(l)) throw new TypeError('Object iterator must return a key-value pair');
          ((p = l[0]),
            u.hasOwnProp(i, p)
              ? ((c = i[p]), (i[p] = u.isArray(c) ? [...c, l[1]] : [c, l[1]]))
              : (i[p] = l[1]));
        }
        r(i, a);
      } else t != null && o(a, t, n);
      return this;
    }
    get(t, a) {
      if (((t = Wt(t)), t)) {
        let n = u.findKey(this, t);
        if (n) {
          let s = this[n];
          if (!a) return s;
          if (a === !0) return Em(s);
          if (u.isFunction(a)) return a.call(this, s, n);
          if (u.isRegExp(a)) return a.exec(s);
          throw new TypeError('parser must be boolean|regexp|function');
        }
      }
    }
    has(t, a) {
      if (((t = Wt(t)), t)) {
        let n = u.findKey(this, t);
        return !!(n && this[n] !== void 0 && (!a || Nn(this, this[n], n, a)));
      }
      return !1;
    }
    delete(t, a) {
      let n = this,
        s = !1;
      function o(r) {
        if (((r = Wt(r)), r)) {
          let i = u.findKey(n, r);
          i && (!a || Nn(n, n[i], i, a)) && (delete n[i], (s = !0));
        }
      }
      return (u.isArray(t) ? t.forEach(o) : o(t), s);
    }
    clear(t) {
      let a = Object.keys(this),
        n = a.length,
        s = !1;
      for (; n--;) {
        let o = a[n];
        (!t || Nn(this, this[o], o, t, !0)) && (delete this[o], (s = !0));
      }
      return s;
    }
    normalize(t) {
      let a = this,
        n = Object.create(null);
      return (
        u.forEach(this, (s, o) => {
          let r = u.findKey(n, o);
          if (r) {
            ((a[r] = Ra(s)), delete a[o]);
            return;
          }
          let i = ki(t ? Im(o) : String(o).trim());
          (i !== o && delete a[o], (a[i] = Ra(s)), (n[i] = !0));
        }),
        this
      );
    }
    concat(...t) {
      return this.constructor.concat(this, ...t);
    }
    toJSON(t) {
      let a = Object.create(null);
      return (
        u.forEach(this, (n, s) => {
          n != null && n !== !1 && (a[s] = t && u.isArray(n) ? n.join(', ') : n);
        }),
        a
      );
    }
    [Symbol.iterator]() {
      return Object.entries(this.toJSON())[Symbol.iterator]();
    }
    toString() {
      return Object.entries(this.toJSON()).map(([t, a]) => t + ': ' + a).join(`
`);
    }
    getSetCookie() {
      let t = this.get('set-cookie');
      return u.isArray(t) ? t : t == null || t === !1 ? [] : [t];
    }
    get [Symbol.toStringTag]() {
      return 'AxiosHeaders';
    }
    static from(t) {
      return t instanceof this ? t : new this(t);
    }
    static parseParameters(t) {
      return Tm(t);
    }
    static concat(t, ...a) {
      let n = new this(t);
      return (a.forEach((s) => n.set(s)), n);
    }
    static accessor(t) {
      let n = (this[Bi] = this[Bi] = { accessors: {} }).accessors,
        s = this.prototype;
      function o(r) {
        let i = Wt(r);
        n[i] || (Bm(s, r), (n[i] = !0));
      }
      return (u.isArray(t) ? t.forEach(o) : o(t), this);
    }
  };
  Q.accessor([
    'Content-Type',
    'Content-Length',
    'Content-Encoding',
    'Accept',
    'Accept-Encoding',
    'User-Agent',
    'Authorization',
  ]);
  u.reduceDescriptors(Q.prototype, ({ value: e }, t) => {
    let a = t[0].toUpperCase() + t.slice(1);
    return {
      get: () => e,
      set(n) {
        this[a] = n;
      },
    };
  });
  u.freezeMethods(Q);
  var Ne = '[REDACTED ****]',
    Ci = ['httpAgent', 'httpsAgent'],
    km = 100;
  function Ma(e) {
    if (u.hasOwnProp(e, 'toJSON')) return !0;
    let t = new Set([e]),
      a = Object.getPrototypeOf(e);
    for (; a && a !== Object.prototype && a !== Array.prototype && !t.has(a);) {
      if (u.hasOwnProp(a, 'toJSON')) return !0;
      (t.add(a), (a = Object.getPrototypeOf(a)));
    }
    return !1;
  }
  function Fi(e) {
    if (!u.isObject(e)) return !1;
    try {
      return !(
        u.isPlainObject(e) ||
        u.isArray(e) ||
        Ma(e) ||
        u.isDate(e) ||
        u.isRegExp(e) ||
        u.isURLSearchParams(e)
      );
    } catch {
      return !0;
    }
  }
  function Aa(e, t, a) {
    let n = new Set(),
      s = e;
    for (; s && !n.has(s);) {
      n.add(s);
      let o = Object.getOwnPropertyDescriptor(s, t);
      if (o) return 'value' in o ? o.value : void 0;
      if (!a) return;
      s = Object.getPrototypeOf(s);
    }
  }
  function Cm(e) {
    try {
      return (
        u.isObject(Aa(e, 'sockets')) &&
        u.isObject(Aa(e, 'freeSockets')) &&
        u.isObject(Aa(e, 'requests')) &&
        u.isFunction(Aa(e, 'addRequest', !0)) &&
        !u.isPlainObject(e) &&
        !Ma(e)
      );
    } catch {
      return !1;
    }
  }
  function Fm(e) {
    let t;
    try {
      let n = e.constructor;
      t = n && n.name;
    } catch {}
    return `[${typeof t == 'string' && t.length > 0 && t.length <= km ? t : 'Agent'}]`;
  }
  function Lm(e) {
    let t = new Set();
    if (u.isObject(e))
      for (let a of Ci) {
        let n;
        try {
          n = Object.getOwnPropertyDescriptor(e, a);
        } catch {
          continue;
        }
        n && 'value' in n && Fi(n.value) && t.add(n.value);
      }
    return (a, n) =>
      u.isObject(a) && (t.has(a) || (Ci.includes(n) && Fi(a)) || Cm(a)) ? Fm(a) : a;
  }
  function Nm(e, t, a) {
    let n = new Set(t.map((r) => String(r).toLowerCase())),
      s = [],
      o = (r) => {
        if (r === null || typeof r != 'object' || u.isBuffer(r)) return r;
        if (s.indexOf(r) !== -1) return;
        (r instanceof Q && (r = r.toJSON()), s.push(r));
        let i;
        if (u.isArray(r))
          ((i = []),
            r.forEach((c, p) => {
              let l = o(a(c, p));
              u.isUndefined(l) || (i[p] = l);
            }));
        else {
          if (!u.isPlainObject(r) && Ma(r)) return (s.pop(), r);
          i = Object.create(null);
          for (let c of Object.keys(r)) {
            let p = n.has(c.toLowerCase()) ? Ne : o(a(r[c], c));
            u.isUndefined(p) || (i[c] = p);
          }
        }
        return (s.pop(), i);
      };
    return o(e);
  }
  function Dm(e) {
    return e instanceof h
      ? !0
      : !(e instanceof Error) && Object.prototype.toString.call(e) !== '[object Error]'
        ? !1
        : u.hasOwnProp(e, 'isAxiosError') && e.isAxiosError === !0;
  }
  function Vm(e) {
    return e === '__proto__' || e === 'constructor' || e === 'prototype';
  }
  var qm = 100;
  function Mm(e) {
    return u.isArrayBuffer(e) || u.isArrayBufferView(e) || u.isBlob(e) || u.isFile(e);
  }
  function Li(e) {
    let t = new Array(e);
    return (Object.defineProperty(t, 'toJSON', { __proto__: null, value: void 0 }), t);
  }
  function Ni(e, t, a) {
    Object.defineProperty(e, t, {
      __proto__: null,
      value: a,
      writable: !0,
      enumerable: !0,
      configurable: !0,
    });
  }
  var Di = typeof Set < 'u' ? Set.prototype.values : null,
    Lc = {
      '[object Number]': Number.prototype.valueOf,
      '[object String]': String.prototype.valueOf,
      '[object Boolean]': Boolean.prototype.valueOf,
    };
  u.isFunction(u.global.BigInt) && (Lc['[object BigInt]'] = u.global.BigInt.prototype.valueOf);
  function zm(e) {
    let t = Lc[Object.prototype.toString.call(e)];
    if (t)
      try {
        return { value: t.call(e) };
      } catch {
        return;
      }
  }
  function Vi(e, t, a) {
    let n = new Set((a || []).map((r) => String(r).toLowerCase())),
      s = new Set(),
      o = (r, i, c, p) => {
        if (typeof r == 'bigint') return r.toString();
        if (typeof r == 'function' || typeof r == 'symbol') return;
        if (r === null || typeof r != 'object') return r;
        if (c > qm || Mm(r) || u.isStream(r) || u.isReadableStream(r) || Dm(r) || s.has(r)) return;
        let l;
        if (!p && Ma(r))
          try {
            l = r.toJSON;
          } catch {
            return;
          }
        if (u.isFunction(l)) {
          let b;
          try {
            b = l.call(r, i);
          } catch {
            return;
          }
          if (b !== r) {
            s.add(r);
            let w = o(b, i, c, !0);
            return (s.delete(r), w);
          }
        }
        let m = zm(r);
        if (m) return o(m.value, i, c, !0);
        let f;
        if (Di && (r instanceof Set || Object.prototype.toString.call(r) === '[object Set]'))
          try {
            f = Di.call(r);
          } catch {}
        s.add(r);
        let x = (b, w) => {
            let E = String(w);
            if (n.has(E)) return Ne;
            let P = o(b, E, c + 1, !1);
            return u.isUndefined(P) ? null : P;
          },
          S;
        if (f) {
          S = Li(0);
          for (let b of f) Ni(S, S.length, x(b, S.length));
        } else if (u.isArray(r)) {
          S = Li(r.length);
          for (let b = 0; b < S.length; b++) Ni(S, b, u.hasOwnProp(r, b) ? x(r[b], b) : null);
        } else {
          S = Object.create(null);
          for (let [b, w] of Object.entries(r)) {
            if (Vm(b)) continue;
            let E = n.has(b.toLowerCase()) ? Ne : o(w, b, c + 1, !1);
            u.isUndefined(E) || (S[b] = E);
          }
        }
        return (s.delete(r), S);
      };
    try {
      return o(e, t, 0, !1);
    } catch {
      return;
    }
  }
  function Hm(e, t) {
    if (!e || typeof e != 'object') return;
    let a = u.isArray(t) ? t : [],
      n = new Set(a.map((o) => String(o).toLowerCase())),
      s = Object.create(null);
    if (
      (u.hasOwnProp(e, 'status') && (s.status = e.status),
      u.hasOwnProp(e, 'statusText') && (s.statusText = n.has('statustext') ? Ne : e.statusText),
      u.hasOwnProp(e, 'headers') && e.headers != null)
    )
      if (n.has('headers')) s.headers = Ne;
      else {
        let o = Vi(e.headers, 'headers', a);
        u.isUndefined(o) || (s.headers = o);
      }
    if (u.hasOwnProp(e, 'data'))
      if (n.has('data')) s.data = Ne;
      else {
        let o = Vi(e.data, 'data', a);
        u.isUndefined(o) || (s.data = o);
      }
    return s;
  }
  function qi(e) {
    try {
      return String(e);
    } catch {
      return '';
    }
  }
  function $m(e) {
    return (
      e.errors
        .map((a) => {
          try {
            return a && a.message ? qi(a.message) : qi(a);
          } catch {
            return '';
          }
        })
        .filter(Boolean)
        .join('; ') ||
      e.name ||
      'AggregateError'
    );
  }
  var Gm = `
Caused by: `,
    Qn = Symbol('causeStack');
  function Ym(e, t) {
    let a = u.hasOwnProp(e, Qn) && e[Qn];
    return a && t.endsWith(a) ? t.length - a.length : -1;
  }
  function Wm(e, t) {
    try {
      let a = t && t.stack;
      if (typeof a != 'string' || !a) return;
      let n = e.stack;
      if (typeof n != 'string' || !n) return;
      let s = Gm + a;
      ((e.stack = n + s), Object.defineProperty(e, Qn, { __proto__: null, value: s }));
    } catch {}
  }
  var h = class e extends Error {
    static from(t, a, n, s, o, r) {
      let i = t.message;
      !i && u.isArray(t.errors) && t.errors.length && (i = $m(t));
      let c = new e(i, a || t.code, n, s, o);
      return (
        Object.defineProperty(c, 'cause', {
          __proto__: null,
          value: t,
          writable: !0,
          enumerable: !1,
          configurable: !0,
        }),
        (c.name = t.name),
        Wm(c, t),
        t.status != null && c.status == null && (c.status = t.status),
        r && Object.assign(c, r),
        c
      );
    }
    constructor(t, a, n, s, o) {
      (super(t),
        Object.defineProperty(this, 'message', {
          __proto__: null,
          value: t,
          enumerable: !0,
          writable: !0,
          configurable: !0,
        }),
        (this.name = 'AxiosError'),
        (this.isAxiosError = !0),
        a && (this.code = a),
        n && (this.config = n),
        s && (this.request = s),
        o && ((this.response = o), (this.status = o.status)));
    }
    toJSON() {
      let t = this.config,
        a = t && u.hasOwnProp(t, 'redact') ? t.redact : void 0,
        n = Lm(t),
        s = u.isArray(a) && a.length > 0 ? Nm(t, a, n) : u.toJSONObject(t, n),
        o = t && u.hasOwnProp(t, 'serializeErrorResponse') && t.serializeErrorResponse === !0,
        r = {
          message: this.message,
          name: this.name,
          description: this.description,
          number: this.number,
          fileName: this.fileName,
          lineNumber: this.lineNumber,
          columnNumber: this.columnNumber,
          stack: this.stack,
          config: s,
          code: this.code,
          status: this.status,
        };
      if (o) {
        let i;
        try {
          let c = this.response;
          i = c ? Hm(c, a) : void 0;
        } catch {
          i = void 0;
        }
        i !== void 0 && (r.response = i);
      }
      return r;
    }
  };
  h.ERR_BAD_OPTION_VALUE = 'ERR_BAD_OPTION_VALUE';
  h.ERR_BAD_OPTION = 'ERR_BAD_OPTION';
  h.ECONNABORTED = 'ECONNABORTED';
  h.ETIMEDOUT = 'ETIMEDOUT';
  h.ECONNREFUSED = 'ECONNREFUSED';
  h.ERR_NETWORK = 'ERR_NETWORK';
  h.ERR_FR_TOO_MANY_REDIRECTS = 'ERR_FR_TOO_MANY_REDIRECTS';
  h.ERR_DEPRECATED = 'ERR_DEPRECATED';
  h.ERR_BAD_RESPONSE = 'ERR_BAD_RESPONSE';
  h.ERR_BAD_REQUEST = 'ERR_BAD_REQUEST';
  h.ERR_CANCELED = 'ERR_CANCELED';
  h.ERR_NOT_SUPPORT = 'ERR_NOT_SUPPORT';
  h.ERR_INVALID_URL = 'ERR_INVALID_URL';
  h.ERR_FORM_DATA_DEPTH_EXCEEDED = 'ERR_FORM_DATA_DEPTH_EXCEEDED';
  var Dn = {
      isBufferAvailable() {
        return typeof Buffer < 'u';
      },
      from(e) {
        return Buffer.from(e);
      },
    },
    Nc = 100;
  function Jn(e) {
    return u.isPlainObject(e) || u.isArray(e);
  }
  function Dc(e) {
    return u.endsWith(e, '[]') ? e.slice(0, -2) : e;
  }
  function Vn(e, t, a) {
    return e
      ? e
          .concat(t)
          .map(function (s, o) {
            return ((s = Dc(s)), !a && o ? '[' + s + ']' : s);
          })
          .join(a ? '.' : '')
      : t;
  }
  function Xm(e) {
    return u.isArray(e) && !e.some(Jn);
  }
  var Km = u.toFlatObject(u, {}, null, function (t) {
    return /^is[A-Z]/.test(t);
  });
  function za(e, t, a) {
    if (!u.isObject(e)) throw new TypeError('target must be an object');
    t = t || new (Ec || FormData)();
    let n = (P, g) => {
        let v = u.getSafeProp(a, P);
        return u.isUndefined(v) ? g : v;
      },
      s = n('metaTokens', !0),
      o = n('visitor') || b,
      r = n('dots', !1),
      i = n('indexes', !1),
      c = n('Blob') || (typeof Blob < 'u' && Blob),
      p = n('maxDepth', Nc),
      l = c && u.isSpecCompliantForm(t),
      m = [];
    if (!u.isFunction(o)) throw new TypeError('visitor must be a function');
    function f(P) {
      if (P === null) return '';
      if (u.isDate(P)) return P.toISOString();
      if (u.isBoolean(P)) return P.toString();
      if (!l && u.isBlob(P)) throw new h('Blob is not supported. Use a Buffer instead.');
      if (u.isArrayBuffer(P) || u.isTypedArray(P)) {
        if (l && typeof c == 'function') return new c([P]);
        if (Dn && Dn.isBufferAvailable()) return Dn.from(P);
        throw new h('Blob is not supported. Use a Buffer instead.', h.ERR_NOT_SUPPORT);
      }
      return P;
    }
    function x(P) {
      if (P > p)
        throw new h(
          'Object is too deeply nested (' + P + ' levels). Max depth: ' + p,
          h.ERR_FORM_DATA_DEPTH_EXCEEDED,
        );
    }
    function S(P, g) {
      if (p === 1 / 0) return JSON.stringify(P);
      let v = [];
      return JSON.stringify(P, function (j, k) {
        if (!u.isObject(k)) return k;
        for (; v.length && v[v.length - 1] !== this;) v.pop();
        return (v.push(k), x(g + v.length - 1), k);
      });
    }
    function b(P, g, v) {
      let C = P;
      if (u.isReactNative(t) && u.isReactNativeBlob(P)) return (t.append(Vn(v, g, r), f(P)), !1);
      if (P && !v && typeof P == 'object') {
        if (u.endsWith(g, '{}')) ((g = s ? g : g.slice(0, -2)), (P = S(P, 1)));
        else if (
          (u.isArray(P) && Xm(P)) ||
          ((u.isFileList(P) || u.endsWith(g, '[]')) && (C = u.toArray(P)))
        )
          return (
            (g = Dc(g)),
            C.forEach(function (k, B) {
              !(u.isUndefined(k) || k === null) &&
                t.append(i === !0 ? Vn([g], B, r) : i === null ? g : g + '[]', f(k));
            }),
            !1
          );
      }
      return Jn(P) ? !0 : (t.append(Vn(v, g, r), f(P)), !1);
    }
    let w = Object.assign(Km, { defaultVisitor: b, convertValue: f, isVisitable: Jn });
    function E(P, g, v = 0) {
      if (!u.isUndefined(P)) {
        if ((x(v), m.indexOf(P) !== -1))
          throw new Error('Circular reference detected in ' + g.join('.'));
        (m.push(P),
          u.forEach(P, function (j, k) {
            (!(u.isUndefined(j) || j === null) &&
              o.call(t, j, u.isString(k) ? k.trim() : k, g, w)) === !0 &&
              E(j, g ? g.concat(k) : [k], v + 1);
          }),
          m.pop());
      }
    }
    if (!u.isObject(e)) throw new TypeError('data must be an object');
    return (E(e), t);
  }
  function Mi(e) {
    let t = { '!': '%21', "'": '%27', '(': '%28', ')': '%29', '~': '%7E', '%20': '+' };
    return encodeURIComponent(e).replace(/[!'()~]|%20/g, function (n) {
      return t[n];
    });
  }
  function Vc(e, t) {
    ((this._pairs = []), e && za(e, this, t));
  }
  var qc = Vc.prototype;
  qc.append = function (t, a) {
    this._pairs.push([t, a]);
  };
  qc.toString = function (t) {
    let a = t ? (n) => t.call(this, n, Mi) : Mi;
    return this._pairs
      .map(function (s) {
        return a(s[0]) + '=' + a(s[1]);
      }, '')
      .join('&');
  };
  function Qm(e) {
    return encodeURIComponent(e)
      .replace(/%3A/gi, ':')
      .replace(/%24/g, '$')
      .replace(/%2C/gi, ',')
      .replace(/%20/g, '+');
  }
  function xs(e, t, a) {
    if (!t) return e;
    e = e || '';
    let n = u.isFunction(a) ? { serialize: a } : a,
      s = u.getSafeProp(n, 'encode') || Qm,
      o = u.getSafeProp(n, 'serialize'),
      r;
    if (
      (o ? (r = o(t, n)) : (r = u.isURLSearchParams(t) ? t.toString() : new Vc(t, n).toString(s)),
      r)
    ) {
      let i = e.indexOf('#');
      (i !== -1 && (e = e.slice(0, i)), (e += (e.indexOf('?') === -1 ? '?' : '&') + r));
    }
    return e;
  }
  var Xt = Symbol('internals');
  function Mc(e) {
    return e ? e.length : 0;
  }
  function zi(e) {
    if (e) for (; e.length && e[e.length - 1] === null;) e.pop();
  }
  function Jm(e) {
    return typeof e == 'string' && e !== '' && String(Number(e)) === e ? Number(e) : e;
  }
  function Kt(e, t) {
    let a = e.handlers,
      n = Mc(a);
    (a !== t.handlersRef
      ? ((t.handlersRef = a), t.handlerEntries.clear())
      : n !== t.handlersLength &&
        (n
          ? t.handlerEntries.forEach(function (o, r) {
              a[o.index] !== o.handler && t.handlerEntries.delete(r);
            })
          : t.handlerEntries.clear()),
      (t.handlersLength = n));
  }
  var Ia = class {
      constructor() {
        ((this.handlers = []),
          (this[Xt] = {
            handlersRef: this.handlers,
            handlersLength: this.handlers.length,
            handlerEntries: new Map(),
            iterationDepth: 0,
            nextId: 0,
          }));
      }
      use(t, a, n) {
        let s = {
            fulfilled: t,
            rejected: a,
            synchronous: n && u.hasOwnInPrototypeChain(n, 'synchronous') ? n.synchronous : !1,
            runWhen: n && u.hasOwnInPrototypeChain(n, 'runWhen') ? n.runWhen : null,
          },
          o = this[Xt];
        (this.handlers == null && (this.handlers = []), Kt(this, o));
        let r = o.nextId++;
        return (
          this.handlers.push(s),
          o.handlerEntries.set(r, { handler: s, index: this.handlers.length - 1 }),
          (o.handlersLength = this.handlers.length),
          r
        );
      }
      eject(t) {
        let a = this[Xt];
        Kt(this, a);
        let n = Jm(t),
          s = a.handlerEntries.get(n);
        if (s) {
          if ((a.handlerEntries.delete(n), this.handlers[s.index] !== s.handler)) return;
          ((this.handlers[s.index] = null),
            a.iterationDepth || (zi(this.handlers), (a.handlersLength = this.handlers.length)));
        }
      }
      clear() {
        this.handlers && ((this.handlers = []), Kt(this, this[Xt]));
      }
      forEach(t) {
        let a = this[Xt];
        (Kt(this, a), a.iterationDepth++);
        try {
          u.forEach(this.handlers, function (s) {
            s !== null && t(s);
          });
        } finally {
          --a.iterationDepth ||
            (Kt(this, a), zi(this.handlers), (a.handlersLength = Mc(this.handlers)));
        }
      }
    },
    Ha = {
      silentJSONParsing: !0,
      forcedJSONParsing: !0,
      clarifyTimeoutError: !1,
      legacyInterceptorReqResOrdering: !0,
      advertiseZstdAcceptEncoding: !1,
      validateStatusUndefinedResolves: !0,
      encodeBasicAuthUsername: !1,
    },
    Zm = _c.URLSearchParams,
    qn = 'abcdefghijklmnopqrstuvwxyz',
    Hi = '0123456789',
    zc = { DIGIT: Hi, ALPHA: qn, ALPHA_DIGIT: qn + qn.toUpperCase() + Hi },
    ef = (e = 16, t = zc.ALPHA_DIGIT) => {
      let a = '',
        { length: n } = t,
        s = new Uint32Array(e);
      Sd.randomFillSync(s);
      for (let o = 0; o < e; o++) a += t[s[o] % n];
      return a;
    },
    tf = {
      isNode: !0,
      classes: { URLSearchParams: Zm, FormData: Ec, Blob: (typeof Blob < 'u' && Blob) || null },
      ALPHABET: zc,
      generateString: ef,
      protocols: ['http', 'https', 'file', 'data'],
    },
    hs = typeof window < 'u' && typeof document < 'u',
    Zn = (typeof navigator == 'object' && navigator) || void 0,
    af = hs && (!Zn || ['ReactNative', 'NativeScript', 'NS'].indexOf(Zn.product) < 0),
    nf =
      typeof WorkerGlobalScope < 'u' &&
      self instanceof WorkerGlobalScope &&
      typeof self.importScripts == 'function',
    sf = (hs && window.location.href) || 'http://localhost',
    of = Object.freeze({
      __proto__: null,
      hasBrowserEnv: hs,
      hasStandardBrowserEnv: af,
      hasStandardBrowserWebWorkerEnv: nf,
      navigator: Zn,
      origin: sf,
    }),
    $ = { ...of, ...tf };
  function rf(e, t) {
    return za(e, new $.classes.URLSearchParams(), {
      visitor: function (a, n, s, o) {
        return $.isNode && u.isBuffer(a)
          ? (this.append(n, a.toString('base64')), !1)
          : o.defaultVisitor.apply(this, arguments);
      },
      ...t,
    });
  }
  var $i = Nc;
  function Hc(e) {
    if (e > $i)
      throw new h(
        'FormData field is too deeply nested (' + e + ' levels). Max depth: ' + $i,
        h.ERR_FORM_DATA_DEPTH_EXCEEDED,
      );
  }
  function cf(e) {
    let t = [],
      a = /[^.[\]]+|\[([^.[\]]*)]/g,
      n;
    for (; (n = a.exec(e)) !== null;) (Hc(t.length), t.push(n[0] === '[]' ? '' : n[1] || n[0]));
    return t;
  }
  function $c(e) {
    let t = {},
      a = Object.keys(e),
      n,
      s = a.length,
      o;
    for (n = 0; n < s; n++) ((o = a[n]), (t[o] = e[o]));
    return t;
  }
  function Gc(e) {
    if (!u.isArray(e)) return e;
    let t = Object.keys(e);
    return t.length !== e.length || t.some((a, n) => a !== String(n)) ? $c(e) : e;
  }
  function pf(e) {
    let t = [e];
    for (; t.length;) {
      let a = t.pop();
      Object.keys(a).forEach((n) => {
        let s = (a[n] = Gc(a[n]));
        (u.isArray(s) || u.isPlainObject(s)) && t.push(s);
      });
    }
    return e;
  }
  function Yc(e) {
    function t(a, n, s, o) {
      Hc(o);
      let r = a[o++];
      if (r === '__proto__') return !0;
      let i = Number.isFinite(+r),
        c = o >= a.length;
      return (
        (r = !r && u.isArray(s) ? s.length : r),
        c
          ? (u.hasOwnProp(s, r)
              ? ((s[r] = Gc(s[r])), (s[r] = u.isArray(s[r]) ? s[r].concat(n) : [s[r], n]))
              : (s[r] = n),
            !i)
          : ((!u.hasOwnProp(s, r) || !u.isObject(s[r])) && (s[r] = []),
            t(a, n, s[r], o) && u.isArray(s[r]) && (s[r] = $c(s[r])),
            !i)
      );
    }
    if (u.isFormData(e) && u.isFunction(e.entries)) {
      let a = {};
      return (
        u.forEachEntry(e, (n, s) => {
          t(cf(n), s, a, 0);
        }),
        pf(a)
      );
    }
    return null;
  }
  var Wc = Object.freeze([
      'get',
      'delete',
      'head',
      'options',
      'post',
      'put',
      'patch',
      'purge',
      'link',
      'unlink',
      'query',
    ]),
    St = (e, t) => (e != null && u.hasOwnProp(e, t) ? e[t] : void 0);
  function lf(e, t, a) {
    if (u.isString(e))
      try {
        return ((t || JSON.parse)(e), u.trim(e));
      } catch (n) {
        if (n.name !== 'SyntaxError') throw n;
      }
    return (a || JSON.stringify)(e);
  }
  var Rt = {
    transitional: Ha,
    adapter: ['xhr', 'http', 'fetch'],
    transformRequest: [
      function (t, a) {
        let n = a.getContentType() || '',
          s = n.indexOf('application/json') > -1,
          o = u.isObject(t);
        if ((o && u.isHTMLForm(t) && (t = new FormData(t)), u.isFormData(t)))
          return s ? JSON.stringify(Yc(t)) : t;
        if (
          u.isArrayBuffer(t) ||
          u.isBuffer(t) ||
          u.isStream(t) ||
          u.isFile(t) ||
          u.isBlob(t) ||
          u.isReadableStream(t)
        )
          return t;
        if (u.isArrayBufferView(t)) return t.buffer;
        if (u.isURLSearchParams(t))
          return (
            a.setContentType('application/x-www-form-urlencoded;charset=utf-8', !1),
            t.toString()
          );
        let i;
        if (o) {
          let c = St(this, 'formSerializer');
          if (n.indexOf('application/x-www-form-urlencoded') > -1) return rf(t, c).toString();
          if ((i = u.isFileList(t)) || n.indexOf('multipart/form-data') > -1) {
            let p = St(this, 'env'),
              l = p && p.FormData;
            return za(i ? { 'files[]': t } : t, l && new l(), c);
          }
        }
        return o || s ? (a.setContentType('application/json', !1), lf(t)) : t;
      },
    ],
    transformResponse: [
      function (t) {
        let a = St(this, 'transitional') || Rt.transitional,
          n = a && a.forcedJSONParsing,
          s = St(this, 'responseType'),
          o = s === 'json';
        if (u.isResponse(t) || u.isReadableStream(t)) return t;
        if (t && u.isString(t) && ((n && !s) || o)) {
          let i = !(a && a.silentJSONParsing) && o;
          try {
            return JSON.parse(t, St(this, 'parseReviver'));
          } catch (c) {
            if (i)
              throw c.name === 'SyntaxError'
                ? h.from(c, h.ERR_BAD_RESPONSE, this, null, St(this, 'response'))
                : c;
          }
        }
        return t;
      },
    ],
    timeout: 0,
    xsrfCookieName: 'XSRF-TOKEN',
    xsrfHeaderName: 'X-XSRF-TOKEN',
    maxContentLength: -1,
    maxBodyLength: -1,
    env: { FormData: $.classes.FormData, Blob: $.classes.Blob },
    validateStatus: function (t) {
      return t >= 200 && t < 300;
    },
    headers: { common: { Accept: 'application/json, text/plain, */*', 'Content-Type': void 0 } },
  };
  u.forEach(Wc, (e) => {
    Rt.headers[e] = {};
  });
  function Mn(e, t) {
    let a = this || Rt,
      n = t || a,
      s = Q.from(n.headers),
      o = n.data;
    return (
      u.forEach(e, function (i) {
        o = i.call(a, o, s.normalize(), t ? t.status : void 0);
      }),
      s.normalize(),
      o
    );
  }
  function Xc(e) {
    return !!(e && e.__CANCEL__);
  }
  var Me = class extends h {
    constructor(t, a, n) {
      (super(t ?? 'canceled', h.ERR_CANCELED, a, n),
        (this.name = 'CanceledError'),
        (this.__CANCEL__ = !0));
    }
  };
  function wt(e, t, a) {
    let n = a.config.validateStatus;
    !a.status || !n || n(a.status)
      ? e(a)
      : t(
          new h(
            'Request failed with status code ' + a.status,
            a.status >= 400 && a.status < 500 ? h.ERR_BAD_REQUEST : h.ERR_BAD_RESPONSE,
            a.config,
            a.request,
            a,
          ),
        );
  }
  function uf(e) {
    return typeof e != 'string' ? !1 : /^([a-z][a-z\d+\-.]*:)?\/\//i.test(e);
  }
  function df(e, t) {
    if (!t) return e;
    let a = e.length;
    for (; a > 0 && e.charCodeAt(a - 1) === 47;) a--;
    return a === 0
      ? '/' + t.replace(/^[/\\\t\n\r]+/, '')
      : e.slice(0, a) + '/' + t.replace(/^\/+/, '');
  }
  var mf = /[\t\n\r]/g;
  function Kc(e) {
    if (typeof e != 'string') return e;
    let t = 0;
    for (; t < e.length && e.charCodeAt(t) <= 32;) t++;
    return e.slice(t).replace(mf, '');
  }
  var ff = /^https?:(?!\/\/)/i;
  function xf(e) {
    return e && e.replace(/(^|&)([^=&]*=)?[^&]+/g, (t, a, n = '') => `${a}${n}${Ne}`);
  }
  function hf(e) {
    let t = e.replace(/^(https?:\/{0,2})[^/?#]*@/i, `$1${Ne}@`),
      a = t.indexOf('#'),
      s = (a === -1 ? t : t.slice(0, a)).replace(/([?&][^=&#]*=)[^&#]*/g, `$1${Ne}`);
    return a === -1 ? s : `${s}#${xf(t.slice(a + 1))}`;
  }
  function Gi(e, t) {
    if (typeof e == 'string') {
      let a = Kc(e);
      if (ff.test(a))
        throw new h(
          `Invalid URL ${JSON.stringify(hf(a))}: missing "//" after protocol`,
          h.ERR_INVALID_URL,
          t,
        );
    }
  }
  function bs(e, t, a, n) {
    Gi(t, n);
    let s = !uf(t);
    return e && (s || a === !1) ? (Gi(e, n), df(e, t)) : t;
  }
  var bf = Object.prototype.hasOwnProperty,
    vf = { ftp: 21, gopher: 70, http: 80, https: 443, ws: 80, wss: 443 };
  function gf(e) {
    try {
      return new URL(e);
    } catch {
      return null;
    }
  }
  function Yi(e) {
    let t = process.env;
    if (!(e in Object.prototype && !bf.call(t, e))) return t[e];
  }
  function Ba(e) {
    return Yi(e.toLowerCase()) || Yi(e.toUpperCase()) || '';
  }
  function yf(e, t) {
    let a = Ba('no_proxy').toLowerCase();
    return a
      ? a === '*'
        ? !1
        : a.split(/[,\s]/).every((n) => {
            if (!n) return !0;
            let s = n.match(/^(.+):(\d+)$/),
              o = s ? s[1] : n,
              r = s ? parseInt(s[2], 10) : 0;
            return r && r !== t
              ? !0
              : /^[.*]/.test(o)
                ? (o.charAt(0) === '*' && (o = o.slice(1)), !e.endsWith(o))
                : e !== o;
          })
      : !0;
  }
  function Sf(e) {
    let t = (typeof e == 'string' ? gf(e) : e) || {},
      a = t.protocol,
      n = t.host,
      s = t.port;
    if (
      typeof n != 'string' ||
      !n ||
      typeof a != 'string' ||
      ((a = a.split(':', 1)[0]),
      (n = n.replace(/:\d*$/, '')),
      (s = parseInt(s, 10) || vf[a] || 0),
      !yf(n, s))
    )
      return '';
    let o = Ba(a + '_proxy') || Ba('all_proxy');
    return (o && o.indexOf('://') === -1 && (o = a + '://' + o), o);
  }
  var ea = '1.23.0';
  function Ta(e) {
    let t = /^([-+\w]{1,25}):(?:\/\/)?/.exec(e);
    return (t && t[1].toLowerCase()) || '';
  }
  var wf = /^([^,;/]+\/[^,;/]+)?((?:;[^,;=]+=[^,;]+)*)(;base64)?,([\s\S]*)$/i;
  function Of(e, t, a) {
    let n = (a && a.Blob) || $.classes.Blob,
      s = Ta(e);
    if ((t === void 0 && n && (t = !0), s === 'data')) {
      e = s.length ? e.slice(s.length + 1) : e;
      let o = wf.exec(e);
      if (!o) throw new h('Invalid URL', h.ERR_INVALID_URL);
      let r = o[1],
        i = o[2],
        c = o[3] ? 'base64' : 'utf8',
        p = o[4],
        l = '';
      r ? (l = i ? r + i : r) : i && (l = 'text/plain' + i);
      let m =
        c === 'base64'
          ? Buffer.from(
              p.replace(/%([\da-f]{2})/gi, (f, x) => String.fromCharCode(parseInt(x, 16))),
              'base64',
            )
          : Buffer.from(decodeURIComponent(p), c);
      if (t) {
        if (!n) throw new h('Blob is not supported', h.ERR_NOT_SUPPORT);
        return new n([m], { type: l });
      }
      return m;
    }
    throw new h('Unsupported protocol ' + s, h.ERR_NOT_SUPPORT);
  }
  var Af = ['content-type', 'content-length'];
  function Qc(e, t, a) {
    if (a !== 'content-only') {
      e.set(t);
      return;
    }
    Object.entries(t || {}).forEach(([n, s]) => {
      Af.includes(n.toLowerCase()) && e.set(n, s);
    });
  }
  var zn = Symbol('internals'),
    ka = class extends ye.Transform {
      constructor(t) {
        ((t = u.toFlatObject(
          t,
          {
            maxRate: 0,
            chunkSize: 64 * 1024,
            minChunkSize: 100,
            timeWindow: 500,
            ticksRate: 2,
            samplesCount: 15,
          },
          null,
          (n, s) => !u.isUndefined(s[n]),
        )),
          super({ readableHighWaterMark: t.chunkSize }));
        let a = (this[zn] = {
          timeWindow: t.timeWindow,
          chunkSize: t.chunkSize,
          maxRate: t.maxRate,
          minChunkSize: t.minChunkSize,
          bytesSeen: 0,
          isCaptured: !1,
          notifiedBytesLoaded: 0,
          ts: Date.now(),
          bytes: 0,
          onReadCallback: null,
        });
        this.on('newListener', (n) => {
          n === 'progress' && (a.isCaptured || (a.isCaptured = !0));
        });
      }
      _read(t) {
        let a = this[zn];
        return (a.onReadCallback && a.onReadCallback(), super._read(t));
      }
      _transform(t, a, n) {
        let s = this[zn],
          o = s.maxRate,
          r = this.readableHighWaterMark,
          i = s.timeWindow,
          c = 1e3 / i,
          p = o / c,
          l = s.minChunkSize !== !1 ? Math.max(s.minChunkSize, p * 0.01) : 0;
        o && (l = Math.min(p, l));
        let m = (x, S) => {
            let b = Buffer.byteLength(x);
            ((s.bytesSeen += b),
              (s.bytes += b),
              s.isCaptured && this.emit('progress', s.bytesSeen),
              this.push(x)
                ? process.nextTick(S)
                : (s.onReadCallback = () => {
                    ((s.onReadCallback = null), process.nextTick(S));
                  }));
          },
          f = (x, S) => {
            if (this.destroyed) return S();
            let b = Buffer.byteLength(x),
              w = null,
              E = r,
              P,
              g = 0;
            if (o) {
              let v = Date.now();
              ((!s.ts || (g = v - s.ts) >= i) &&
                ((s.ts = v), (P = p - s.bytes), (s.bytes = P < 0 ? -P : 0), (g = 0)),
                (P = p - s.bytes));
            }
            if (o) {
              if (P <= 0)
                return setTimeout(() => {
                  S(null, x);
                }, i - g);
              P < E && (E = Math.max(1, Math.floor(P)));
            }
            (E && b > E && b - E > l && ((w = x.subarray(E)), (x = x.subarray(0, E))),
              m(
                x,
                w
                  ? () => {
                      process.nextTick(S, null, w);
                    }
                  : S,
              ));
          };
        f(t, function x(S, b) {
          if (S) return n(S);
          b ? f(b, x) : n(null);
        });
      }
    },
    { asyncIterator: Wi } = Symbol,
    Jc = async function* (e) {
      e.stream
        ? yield* e.stream()
        : e.arrayBuffer
          ? yield await e.arrayBuffer()
          : e[Wi]
            ? yield* e[Wi]()
            : yield e;
    },
    Pf = $.ALPHABET.ALPHA_DIGIT + '-_',
    ta = typeof TextEncoder == 'function' ? new TextEncoder() : new ps.TextEncoder(),
    nt = `\r
`,
    Ef = ta.encode(nt),
    _f = 2,
    es = class {
      constructor(t, a) {
        let { escapeName: n } = this.constructor,
          s = u.isString(a),
          o = `Content-Disposition: form-data; name="${n(t)}"${!s && a.name ? `; filename="${n(a.name)}"` : ''}${nt}`;
        if (s) a = ta.encode(String(a).replace(/\r?\n|\r\n?/g, nt));
        else {
          let r = String(a.type || 'application/octet-stream').replace(/[\r\n]/g, '');
          o += `Content-Type: ${r}${nt}`;
        }
        ((this.headers = ta.encode(o + nt)),
          (this.contentLength = s ? a.byteLength : a.size),
          (this.size = this.headers.byteLength + this.contentLength + _f),
          (this.name = t),
          (this.value = a));
      }
      async *encode() {
        yield this.headers;
        let { value: t } = this;
        (u.isTypedArray(t) ? yield t : yield* Jc(t), yield Ef);
      }
      static escapeName(t) {
        return String(t).replace(/[\r\n"]/g, (a) => ({ '\r': '%0D', '\n': '%0A', '"': '%22' })[a]);
      }
    },
    Rf = (e, t, a) => {
      let {
        tag: n = 'form-data-boundary',
        size: s = 25,
        boundary: o = n + '-' + $.generateString(s, Pf),
      } = a || {};
      if (!u.isFormData(e)) throw new TypeError('FormData instance required');
      if (o.length < 1 || o.length > 70) throw new Error('boundary must be 1-70 characters long');
      let r = ta.encode('--' + o + nt),
        i = ta.encode('--' + o + '--' + nt),
        c = i.byteLength,
        p = Array.from(e.entries()).map(([m, f]) => {
          let x = new es(m, f);
          return ((c += x.size), x);
        });
      ((c += r.byteLength * p.length), (c = u.toFiniteNumber(c)));
      let l = { 'Content-Type': `multipart/form-data; boundary=${o}` };
      return (
        Number.isFinite(c) && (l['Content-Length'] = c),
        t && t(l),
        ye.Readable.from(
          (async function* () {
            for (let m of p) (yield r, yield* m.encode());
            yield i;
          })(),
        )
      );
    },
    ts = class extends ye.Transform {
      __transform(t, a, n) {
        (this.push(t), n());
      }
      _transform(t, a, n) {
        if (t.length !== 0 && ((this._transform = this.__transform), t[0] !== 120)) {
          let s = Buffer.alloc(2);
          ((s[0] = 120), (s[1] = 156), this.push(s, a));
        }
        this.__transform(t, a, n);
      }
    },
    as = class {
      constructor() {
        this.sessions = Object.create(null);
      }
      getSession(t, a) {
        a = Object.assign(Object.create(null), { sessionTimeout: 1e3 }, a);
        let n = this.sessions[t];
        if (n) {
          let m = n.length;
          for (let f = 0; f < m; f++) {
            let [x, S] = n[f];
            if (!x.destroyed && !x.closed && ps.isDeepStrictEqual(S, a)) return x;
          }
        }
        let s = Tc.connect(t, a),
          o,
          r,
          i = () => {
            if (o) return;
            ((o = !0), r && (clearTimeout(r), (r = null)));
            let m = n,
              f = m.length,
              x = f;
            for (; x--;)
              if (m[x][0] === s) {
                (f === 1 ? delete this.sessions[t] : m.splice(x, 1), s.closed || s.close());
                return;
              }
          },
          c = s.request,
          { sessionTimeout: p } = a;
        if (p != null) {
          let m = 0;
          s.request = function () {
            let f = c.apply(this, arguments);
            return (
              m++,
              r && (clearTimeout(r), (r = null)),
              f.once('close', () => {
                !--m &&
                  !o &&
                  (r = setTimeout(() => {
                    ((r = null), i());
                  }, p));
              }),
              f
            );
          };
        }
        (s.once('close', i), s.once('error', i), s.once('goaway', i));
        let l = [s, a];
        return (n ? n.push(l) : (n = this.sessions[t] = [l]), s);
      }
    },
    Tf = (e, t) =>
      u.isAsyncFn(e)
        ? function (...a) {
            let n = a.pop();
            e.apply(this, a).then((s) => {
              try {
                t ? n(null, ...t(s)) : n(null, s);
              } catch (o) {
                n(o);
              }
            }, n);
          }
        : e,
    jf = new Set(['localhost', '0.0.0.0']),
    ns = (e) => {
      let t = e.length;
      for (; t && e.charCodeAt(t - 1) === 46;) t--;
      return t === e.length ? e : e.slice(0, t);
    },
    Zc = (e) => {
      let t = e.split('.');
      return t.length !== 4 || t[0] !== '127'
        ? !1
        : t.every((a) => /^\d+$/.test(a) && Number(a) >= 0 && Number(a) <= 255);
    },
    Hn = (e) => {
      if (/^0[xX][0-9a-fA-F]+$/.test(e)) {
        let t = parseInt(e.slice(2), 16);
        return Number.isFinite(t) ? t : null;
      }
      if (e.length > 1 && /^0[0-7]+$/.test(e)) {
        let t = parseInt(e, 8);
        return Number.isFinite(t) ? t : null;
      }
      if (e.length > 1 && /^0[0-9]+$/.test(e)) return null;
      if (/^[0-9]+$/.test(e)) {
        let t = parseInt(e, 10);
        return Number.isFinite(t) ? t : null;
      }
      return null;
    },
    ep = (e) => {
      if (typeof e != 'string' || !e || e.indexOf(':') !== -1) return e;
      let t = e;
      if (
        (t.charAt(0) === '[' && t.charAt(t.length - 1) === ']' && (t = t.slice(1, -1)),
        (t = ns(t)),
        !/^[0-9.xXa-fA-F]+$/.test(t))
      )
        return e;
      let a = t.split('.');
      if (a.some((l) => l === '')) return e;
      if (a.length === 4) {
        let l = a.map(Hn);
        return l.some((m) => m === null || m < 0 || m > 255) ? e : l.join('.');
      }
      if (a.length > 4 || a.length === 1) return e;
      let n = a.slice(0, -1),
        s = a[a.length - 1],
        o = 4 - n.length,
        r = Hn(s);
      if (r === null) return e;
      let i = (1 << (8 * o)) - 1;
      if (r < 0 || r > i) return e;
      let c = new Array(o).fill(0);
      for (let l = o - 1, m = r; l >= 0; l--, m >>= 8) c[l] = m & 255;
      let p = n.map(Hn);
      return p.some((l) => l === null || l < 0 || l > 255) ? e : [...p, ...c].join('.');
    },
    $n = (e) => /^0{1,4}$/.test(e),
    Uf = (e) => {
      if (e === '::') return !0;
      let t = e.indexOf('::');
      if (t !== -1) {
        if (t !== e.lastIndexOf('::')) return !1;
        let n = e.slice(0, t),
          s = e.slice(t + 2),
          o = n ? n.split(':') : [],
          r = s ? s.split(':') : [];
        return o.length + r.length < 8 && o.every($n) && r.every($n);
      }
      let a = e.split(':');
      return a.length === 8 && a.every($n);
    },
    If = (e) => {
      if (e === '::1') return !0;
      let t = e.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
      if (t) return Zc(t[1]);
      let a = e.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
      if (a) {
        let s = parseInt(a[1], 16);
        return s >= 32512 && s <= 32767;
      }
      let n = e.split(':');
      if (n.length === 8) {
        for (let s = 0; s < 7; s++) if (!/^0+$/.test(n[s])) return !1;
        return /^0*1$/.test(n[7]);
      }
      return !1;
    },
    Xi = (e) => (e ? (jf.has(e) || Zc(e) || Uf(e) ? !0 : If(e)) : !1),
    Bf = { http: 80, https: 443, ws: 80, wss: 443, ftp: 21 },
    kf = (e) => {
      let t = e,
        a = 0;
      if (t.charAt(0) === '[') {
        let o = t.indexOf(']');
        if (o !== -1) {
          let r = t.slice(1, o),
            i = t.slice(o + 1);
          return (
            i.charAt(0) === ':' &&
              /^\d+$/.test(i.slice(1)) &&
              (a = Number.parseInt(i.slice(1), 10)),
            [r, a]
          );
        }
      }
      let n = t.indexOf(':'),
        s = t.lastIndexOf(':');
      return (
        n !== -1 &&
          n === s &&
          /^\d+$/.test(t.slice(s + 1)) &&
          ((a = Number.parseInt(t.slice(s + 1), 10)), (t = t.slice(0, s))),
        [t, a]
      );
    },
    Cf = /^(?:::|(?:0{1,4}:){1,4}:|(?:0{1,4}:){5})ffff:(\d+\.\d+\.\d+\.\d+)$/i,
    Ff = /^(?:::|(?:0{1,4}:){1,4}:|(?:0{1,4}:){5})ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i,
    tp = (e) => {
      if (typeof e != 'string' || e.indexOf(':') === -1) return e;
      let t = e.match(Cf);
      if (t) return t[1];
      let a = e.match(Ff);
      if (a) {
        let n = parseInt(a[1], 16),
          s = parseInt(a[2], 16);
        return `${n >> 8}.${n & 255}.${s >> 8}.${s & 255}`;
      }
      return e;
    },
    Lf = /^(?:0|[1-9]\d{0,2})$/,
    ap = (e) => {
      let t = e.split('.');
      return t.length === 4 && t.every((a) => Lf.test(a) && Number(a) <= 255)
        ? t.map(Number)
        : null;
    },
    Nf = /^[0-9a-f]{1,4}$/i,
    Df = (e) => {
      let t = e.split('::');
      if (t.length > 2) return null;
      let a = t[0] ? t[0].split(':') : [];
      if (t.length === 2) {
        let n = t[1] ? t[1].split(':') : [],
          s = 8 - a.length - n.length;
        if (s < 1) return null;
        a.push(...new Array(s).fill('0'), ...n);
      }
      return a.length !== 8 || a.some((n) => !Nf.test(n))
        ? null
        : a.flatMap((n) => {
            let s = Number.parseInt(n, 16);
            return [(s >> 8) & 255, s & 255];
          });
    },
    np = (e) => (typeof e != 'string' || !e ? null : e.indexOf(':') !== -1 ? Df(e) : ap(e)),
    Ki = (e) => {
      if (!e) return e;
      e.charAt(0) === '[' && e.charAt(e.length - 1) === ']' && (e = e.slice(1, -1));
      let t = ns(e);
      if (t.indexOf(':') !== -1)
        try {
          t = new URL('http://[' + t + ']/').hostname.slice(1, -1);
        } catch {
          return t;
        }
      else if (/[\u0080-\uffff]/.test(t)) {
        let n = /^[*.]+/.exec(t),
          s = n ? n[0] : '',
          o = _c.domainToASCII(t.slice(s.length));
        if (!o) return '';
        t = s + ns(o);
      }
      let a = ep(t);
      return a !== t ? a : tp(t);
    },
    Vf = (e) => {
      let t = e,
        a = t.charAt(0) === '[',
        n = t.charAt(t.length - 1) === ']',
        s = t.includes('[') || t.includes(']');
      if (a || n) {
        if (
          !a ||
          !n ||
          ((t = t.slice(1, -1)), t.indexOf(':') === -1 || t.includes('[') || t.includes(']'))
        )
          return null;
      } else if (s) return null;
      if (!t || t.charAt(t.length - 1) === '.') return null;
      let o = t.indexOf(':') !== -1;
      if (o)
        try {
          t = new URL(`http://[${t}]/`).hostname.slice(1, -1);
        } catch {
          return null;
        }
      else if (((t = ep(t)), !ap(t))) return null;
      return { normalized: tp(t), wasIPv6: o };
    },
    qf = /^(.+)\/(0|[1-9]\d{0,2})$/,
    Mf = (e) => {
      if (e.indexOf('/') === -1) return;
      let t = qf.exec(e);
      if (!t) return null;
      let a = Number(t[2]),
        n = Vf(t[1]);
      if (!n) return null;
      let { normalized: s, wasIPv6: o } = n;
      if (o && s.indexOf(':') === -1) {
        if (a < 96) return null;
        a -= 96;
      }
      let r = np(s);
      return !r || a > r.length * 8 ? null : { bytes: r, prefix: a };
    },
    zf = (e, t, a) => {
      let n = a >> 3;
      for (let o = 0; o < n; o++) if (e[o] !== t[o]) return !1;
      let s = a & 7;
      if (s) {
        let o = (255 << (8 - s)) & 255;
        if ((e[n] & o) !== (t[n] & o)) return !1;
      }
      return !0;
    };
  function Hf(e) {
    let t;
    try {
      t = new URL(e);
    } catch {
      return !1;
    }
    let a = Ba('no_proxy').toLowerCase();
    if (!a) return !1;
    if (a === '*') return !0;
    let n = Number.parseInt(t.port, 10) || Bf[t.protocol.split(':', 1)[0]] || 0,
      s = Ki(t.hostname.toLowerCase()),
      o = np(s);
    return a.split(/[\s,]+/).some((r) => {
      if (!r) return !1;
      if (r === '*') return !0;
      let i = Mf(r);
      if (i !== void 0)
        return i !== null && !!o && o.length === i.bytes.length && zf(o, i.bytes, i.prefix);
      let [c, p] = kf(r);
      return (
        (c = Ki(c)),
        !c || (p && p !== n)
          ? !1
          : (c.charAt(0) === '*' && (c = c.slice(1)),
            c.charAt(0) === '.' ? s.endsWith(c) : s === c || (Xi(s) && Xi(c)))
      );
    });
  }
  function $f(e, t) {
    e = e || 10;
    let a = new Array(e),
      n = new Array(e),
      s = 0,
      o = 0,
      r;
    return (
      (t = t !== void 0 ? t : 1e3),
      function (c) {
        let p = Date.now(),
          l = n[o];
        (r || (r = p), (a[s] = c), (n[s] = p));
        let m = o,
          f = 0;
        for (; m !== s;) ((f += a[m++]), (m = m % e));
        if (((s = (s + 1) % e), s === o && (o = (o + 1) % e), p - r < t)) return;
        let x = l && p - l;
        return x ? Math.round((f * 1e3) / x) : void 0;
      }
    );
  }
  function Gf(e, t) {
    let a = 0,
      n = 1e3 / t,
      s,
      o,
      r = (l, m = Date.now()) => {
        ((a = m), (s = null), o && (clearTimeout(o), (o = null)), e(...l));
      };
    return [
      (...l) => {
        let m = Date.now(),
          f = m - a;
        f >= n
          ? r(l, m)
          : ((s = l),
            o ||
              (o = setTimeout(() => {
                ((o = null), r(s));
              }, n - f)));
      },
      () => s && r(s),
      (...l) => r(l),
    ];
  }
  var Pt = (e, t, a = 3) => {
      let n = 0,
        s = $f(50, 250);
      return Gf((o) => {
        if (!o || !u.isNumber(o.loaded)) return;
        let r = o.loaded,
          i = o.lengthComputable ? o.total : void 0,
          c = Math.max(0, i != null ? Math.min(r, i) : r),
          p = Math.max(0, c - n),
          l = s(p);
        n = Math.max(n, c);
        let m = {
          loaded: c,
          total: i,
          progress: i ? c / i : void 0,
          bytes: p,
          rate: l || void 0,
          estimated: l && i ? (i - c) / l : void 0,
          event: o,
          lengthComputable: i != null,
          [t ? 'download' : 'upload']: !0,
        };
        e(m);
      }, a);
    },
    Ca = (e, t) => {
      let a = e != null;
      return [(n) => t[0]({ lengthComputable: a, total: e, loaded: n }), t[1]];
    },
    Fa =
      (e, t = u.asap) =>
      (...a) =>
        t(() => e(...a)),
    Qi = (e) => (e >= 48 && e <= 57) || (e >= 65 && e <= 70) || (e >= 97 && e <= 102),
    vs = (e, t, a) => t + 2 < a && Qi(e.charCodeAt(t + 1)) && Qi(e.charCodeAt(t + 2)),
    La = (e) => (e <= 57 ? e - 48 : (e & 223) - 55),
    Yf = (e) =>
      (e >= 65 && e <= 90) ||
      (e >= 97 && e <= 122) ||
      (e >= 48 && e <= 57) ||
      e === 43 ||
      e === 47 ||
      e === 45 ||
      e === 95,
    Wf = (e) => e === 9 || e === 10 || e === 12 || e === 13 || e === 32,
    Xf = (e) => {
      let t = Math.floor(e / 4),
        a = e % 4;
      return t * 3 + (a === 2 ? 1 : a === 3 ? 2 : 0);
    },
    sp = (e) => {
      let t = e.length,
        a = 0;
      return (
        t > 0 && e.charCodeAt(t - 1) === 61 && (a++, t > 1 && e.charCodeAt(t - 2) === 61 && a++),
        Math.floor(((t - a) * 3) / 4)
      );
    },
    Kf = (e) => {
      if (e.indexOf('%') === -1) return sp(e);
      let t = 0,
        a = 0,
        n = 0;
      for (let o = 0, r = e.length; o < r; o++) {
        let i = e.charCodeAt(o);
        (i === 37 &&
          vs(e, o, r) &&
          ((i = La(e.charCodeAt(o + 1)) * 16 + La(e.charCodeAt(o + 2))), (o += 2)),
          t++,
          (a = n),
          (n = i));
      }
      return Math.floor(((t - (n === 61 ? (a === 61 ? 2 : 1) : 0)) * 3) / 4);
    },
    Qf = (e) => {
      let t = e.length,
        a = 0,
        n = 0,
        s = !1;
      for (let o = 0; o < t; o++) {
        let r = e.charCodeAt(o);
        if (
          (r === 37 &&
            vs(e, o, t) &&
            ((r = La(e.charCodeAt(o + 1)) * 16 + La(e.charCodeAt(o + 2))), (o += 2)),
          !Wf(r))
        ) {
          if (r === 61) {
            n++;
            continue;
          }
          if (!Yf(r) || n > 0) {
            s = !0;
            continue;
          }
          a++;
        }
      }
      return s || n > 2 || (n > 0 && (a + n) % 4 !== 0) || a % 4 === 1 ? sp(e) : Xf(a);
    },
    op = (e, t, a) => {
      if (!e || typeof e != 'string' || !/^data:/i.test(e)) return 0;
      let n = e.indexOf(',');
      if (n < 0) return 0;
      let s = e.slice(5, n),
        o = e.slice(n + 1);
      if (a.test(s)) return t(o);
      let i = 0;
      for (let c = 0, p = o.length; c < p; c++) {
        let l = o.charCodeAt(c);
        if (l === 37 && vs(o, c, p)) ((i += 1), (c += 2));
        else if (l < 128) i += 1;
        else if (l < 2048) i += 2;
        else if (l >= 55296 && l <= 56319 && c + 1 < p) {
          let m = o.charCodeAt(c + 1);
          m >= 56320 && m <= 57343 ? ((i += 4), c++) : (i += 3);
        } else i += 3;
      }
      return i;
    };
  function Jf(e) {
    let t = typeof e == 'string' ? e.indexOf('#') : -1;
    return op(t === -1 ? e : e.slice(0, t), Qf, /; *base64[\t\n\f\r ]*$/i);
  }
  function Zf(e) {
    return op(e, Kf, /;base64$/i);
  }
  var Ji = { flush: Te.constants.Z_SYNC_FLUSH, finishFlush: Te.constants.Z_SYNC_FLUSH },
    ex = {
      flush: Te.constants.BROTLI_OPERATION_FLUSH,
      finishFlush: Te.constants.BROTLI_OPERATION_FLUSH,
    },
    tx = { flush: Te.constants.ZSTD_e_flush, finishFlush: Te.constants.ZSTD_e_flush },
    rp = u.isFunction(Te.createBrotliDecompress),
    ip = u.isFunction(Te.createZstdDecompress),
    cp = 'gzip, compress, deflate' + (rp ? ', br' : ''),
    ax = cp + (ip ? ', zstd' : ''),
    Zi = typeof process < 'u' && process.nextTick ? process.nextTick.bind(process) : u.asap,
    { http: nx, https: sx } = wd,
    $a = /https:?/,
    ec = Symbol('axios.http.socketListener'),
    Zt = Symbol('axios.http.currentReq'),
    Qt = Symbol('axios.http.destroyCleanup');
  function ox() {
    this[Zt] = null;
  }
  function rx(e) {
    let t = this[Zt];
    t && !t.destroyed && t.destroy(e);
  }
  var ss = Symbol('axios.http.installedTunnel'),
    ix = new Map(),
    tc = new WeakMap(),
    ac = new WeakMap(),
    cx = ['createConnection', 'getName'],
    px = [
      'addRequest',
      'createSocket',
      'removeSocket',
      'keepSocketAlive',
      'reuseSocket',
      '_getSession',
      '_cacheSession',
      '_evictSession',
    ],
    nc = { 22: 21, 24: 5 };
  function lx(e = process.versions && process.versions.node) {
    if (!e) return !1;
    let [t, a] = e.split('.').map((n) => Number(n));
    return !Number.isInteger(t) || !Number.isInteger(a)
      ? !1
      : t > 24
        ? !0
        : nc[t] != null && a >= nc[t];
  }
  function sc(e, t = process.versions && process.versions.node) {
    if (!lx(t)) return !1;
    let a = e && e.options;
    return !!(a && u.hasOwnProp(a, 'proxyEnv') && a.proxyEnv != null);
  }
  function ux(e, t, a) {
    return $a.test(e.protocol) ? a || Da.globalAgent : t || cs.globalAgent;
  }
  function dx(e, t) {
    if (
      !process.allowedNodeEnvironmentFlags ||
      !process.allowedNodeEnvironmentFlags.has('--use-env-proxy')
    )
      return e;
    let a = e || t.globalAgent,
      n = a && a.options;
    if (
      !(a instanceof t.Agent) ||
      a.protocol !== t.globalAgent.protocol ||
      !n ||
      !u.hasOwnProp(n, 'proxyEnv') ||
      typeof n.proxyEnv != 'object' ||
      n.proxyEnv === null
    )
      return e;
    for (let o of px)
      if (u.isFunction(t.Agent.prototype[o]) && a[o] !== t.Agent.prototype[o])
        throw new h(
          'proxy: false cannot adapt an agent overriding ' +
            o +
            '; use an agent constructed without proxyEnv',
          h.ERR_BAD_OPTION_VALUE,
        );
    let s = ac.get(a);
    if (!s) {
      s = new t.Agent({ ...n, proxyEnv: void 0 });
      let o = a.destroy;
      ((a.destroy = function () {
        try {
          return o.apply(this, arguments);
        } finally {
          s.destroy();
        }
      }),
        ac.set(a, s));
    }
    for (let o of cx) s[o] = a[o] === t.Agent.prototype[o] ? t.Agent.prototype[o] : ls(a[o], a);
    return s;
  }
  function pp(e) {
    return /^\\\\[.?]\\pipe\\/i.test(e) || e.charAt(0) === '\0';
  }
  function oc(e) {
    return pp(e) ? e : Ea.resolve(e);
  }
  var mx = 103;
  function fx(e) {
    if (pp(e)) return e;
    let t = Ea.resolve(e);
    if (Ea.isAbsolute(e) || Buffer.byteLength(t) <= mx) return t;
    let a = Ea.relative(process.cwd(), t) || '.';
    return Buffer.byteLength(a) < Buffer.byteLength(t) ? a : t;
  }
  function rc(e, t, a) {
    let n = $a.test(e.protocol),
      s = dx(n ? a : t, n ? Da : cs);
    ((e.agent = s), e.agents && (e.agents[n ? 'https' : 'http'] = s));
  }
  function xx(e, t) {
    let a = e.protocol + '//' + e.hostname + ':' + (e.port || '') + '#' + (e.auth || ''),
      n = t ? tc.get(t) || tc.set(t, new Map()).get(t) : ix,
      s = n.get(a);
    if (s) return s;
    let o = t && t.options ? { ...t.options, ...e } : e;
    s = new Rc(o);
    let r = s.callback;
    return (
      (s.callback = function (c, p) {
        let l = t || Da.globalAgent,
          m = l && l.options;
        return r.call(this, c, { ...m, ...p });
      }),
      (s[ss] = !0),
      n.set(a, s),
      s
    );
  }
  var ic = $.protocols.map((e) => e + ':'),
    cc = (e) => {
      if (!u.isString(e)) return e;
      try {
        return decodeURIComponent(e);
      } catch {
        return e;
      }
    },
    pc = (e, [t, a]) => (e.on('end', a).on('error', a), t),
    hx = new as(),
    bx = [
      'host',
      'hostname',
      'port',
      'pathname',
      'search',
      'hash',
      'query',
      'slashes',
      'followRedirects',
      'trackRedirects',
      'sensitiveHeaders',
    ],
    vx = new Set(['followRedirects', 'trackRedirects']);
  function os(e) {
    bx.forEach((t) => {
      u.hasOwnProp(e, t) || ((t in Object.prototype || vx.has(t)) && (e[t] = void 0));
    });
  }
  function gx(e, t, a) {
    ((e.auth = void 0),
      (e.query = void 0),
      up(e, a) || lp(e.headers, new Set(['authorization', 'cookie'])),
      e.beforeRedirects.proxy && e.beforeRedirects.proxy(e),
      e.beforeRedirects.auth && e.beforeRedirects.auth(e),
      e.beforeRedirects.sensitiveHeaders && e.beforeRedirects.sensitiveHeaders(e, a),
      e.beforeRedirects.direct && e.beforeRedirects.direct(e),
      e.beforeRedirects.config && e.beforeRedirects.config(e, t, a),
      e.host && !e.hostname && (e.hostname = e.host),
      (e.host = void 0),
      os(e));
  }
  function lp(e, t) {
    e &&
      Object.keys(e).forEach((a) => {
        t.has(a.toLowerCase()) && delete e[a];
      });
  }
  function up(e, t) {
    if (!t) return !1;
    try {
      return new URL(t.url).origin === new URL(e.href).origin;
    } catch {
      return !1;
    }
  }
  function dp(e, t, a, n, s, o, r = !0) {
    let i = t,
      c = ux(e, o, s);
    if (!i && i !== !1 && r && !sc(c)) {
      let p = Sf(a);
      p && (Hf(a) || (i = new URL(p)));
    }
    if (n && e.headers)
      for (let p of Object.keys(e.headers))
        p.toLowerCase() === 'proxy-authorization' && delete e.headers[p];
    if (
      (n && e.agent && e.agent[ss] && (e.agent = void 0),
      n && e.agents && e.agents.https && e.agents.https[ss] && (e.agents.https = s),
      i)
    ) {
      let p = i instanceof URL,
        l = (b) => (p || u.hasOwnProp(i, b) ? i[b] : void 0),
        m = l('username'),
        f = l('password'),
        x = u.hasOwnProp(i, 'auth') ? i.auth : void 0;
      if ((m && (x = (m || '') + ':' + (f || '')), x)) {
        let b = typeof x == 'object',
          w = b && u.hasOwnProp(x, 'username') ? x.username : void 0,
          E = b && u.hasOwnProp(x, 'password') ? x.password : void 0;
        if (!!(w || E)) x = (w || '') + ':' + (E || '');
        else if (b) throw new h('Invalid proxy authorization', h.ERR_BAD_OPTION, { proxy: i });
      }
      if ($a.test(e.protocol)) {
        if (!(s instanceof Rc)) {
          let b = l('hostname') || l('host'),
            w = l('port'),
            E = l('protocol'),
            P = E ? (E.includes(':') ? E : `${E}:`) : 'http:',
            g = b && b.includes(':') && !b.startsWith('[') ? `[${b}]` : b,
            v = new URL(`${P}//${g}${w ? ':' + w : ''}`),
            C = {
              protocol: v.protocol,
              hostname: v.hostname.replace(/^\[|\]$/g, ''),
              port: v.port,
              auth: x && typeof x == 'string' ? x : void 0,
            };
          v.protocol === 'https:' && (C.ALPNProtocols = ['http/1.1']);
          let j = xx(C, s);
          ((e.agent = j), e.agents && (e.agents.https = j));
        }
      } else {
        if (x) {
          let P = Buffer.from(x, 'utf8').toString('base64');
          e.headers['Proxy-Authorization'] = 'Basic ' + P;
        }
        let b = !1;
        for (let P of Object.keys(e.headers))
          if (P.toLowerCase() === 'host') {
            b = !0;
            break;
          }
        b || (e.headers.host = e.hostname + (e.port ? ':' + e.port : ''));
        let w = l('hostname') || l('host');
        ((e.hostname = w), (e.host = w), (e.port = l('port')), (e.path = a));
        let E = l('protocol');
        E && (e.protocol = E.includes(':') ? E : `${E}:`);
      }
    }
    return (
      (e.beforeRedirects.proxy = function (l) {
        dp(l, t, l.href, !0, s, o, r);
      }),
      !!(i || (t !== !1 && r && sc(c)))
    );
  }
  var yx = typeof process < 'u' && u.kindOf(process) === 'process',
    Sx = (e) =>
      new Promise((t, a) => {
        let n,
          s,
          o = (c, p) => {
            s || ((s = !0), n && n(c, p));
          },
          r = (c) => {
            (o(c), t(c));
          },
          i = (c) => {
            (o(c, !0), a(c));
          };
        e(r, i, (c) => (n = c)).catch(i);
      }),
    wx = ({ address: e, family: t }) => {
      if (!u.isString(e)) throw new h('address must be a string', h.ERR_BAD_OPTION_VALUE);
      return { address: e, family: t || (e.indexOf('.') < 0 ? 6 : 4) };
    },
    lc = (e, t) => wx(u.isObject(e) ? e : { address: e, family: t }),
    uc = new WeakMap(),
    Ox = (e) => {
      let t = uc.get(e);
      if (t) return t;
      let a = Tf(e, (n) => (u.isArray(n) ? n : [n]));
      return (
        (t = (n, s, o) => {
          a(n, s, (r, i, c) => {
            if (r) return o(r);
            let p;
            try {
              p = u.isArray(i) ? i.map((l) => lc(l)) : [lc(i, c)];
            } catch (l) {
              return o(l);
            }
            s.all ? o(r, p) : o(r, p[0].address, p[0].family);
          });
        }),
        uc.set(e, t),
        t
      );
    },
    Ax = {
      request(e, t) {
        let a =
            e.protocol + '//' + e.hostname + ':' + (e.port || (e.protocol === 'https:' ? 443 : 80)),
          { http2Options: n, headers: s } = e,
          o = hx.getSession(a, n),
          {
            HTTP2_HEADER_SCHEME: r,
            HTTP2_HEADER_METHOD: i,
            HTTP2_HEADER_PATH: c,
            HTTP2_HEADER_STATUS: p,
          } = Tc.constants,
          l = { [r]: e.protocol.replace(':', ''), [i]: e.method, [c]: e.path };
        u.forEach(s, (f, x) => {
          x.charAt(0) !== ':' && (l[x] = f);
        });
        let m = o.request(l);
        return (
          m.once('response', (f) => {
            let x = m;
            f = Object.assign({}, f);
            let S = f[p];
            (delete f[p], (x.headers = f), (x.statusCode = +S), t(x));
          }),
          m
        );
      },
    },
    Px =
      yx &&
      function (t) {
        return Sx(async function (n, s, o) {
          let r = (O) => u.getSafeProp(t, O),
            i = r('transitional') || Ha,
            c = r('data'),
            p = r('lookup'),
            l = r('family'),
            m = r('httpVersion');
          m === void 0 && (m = 1);
          let f = m,
            x = r('http2Options'),
            S = r('proxy'),
            b = r('httpAgent'),
            w = r('httpsAgent'),
            E = r('responseType'),
            P = r('responseEncoding'),
            g = r('socketPath'),
            v = r('method').toUpperCase(),
            C = r('maxRedirects'),
            j = r('maxBodyLength'),
            k = r('maxContentLength'),
            B = r('decompress'),
            N,
            z = !1,
            T,
            M;
          try {
            m = +m;
          } catch {
            throw new h(
              'Invalid protocol version: value is not a number',
              h.ERR_BAD_OPTION_VALUE,
              t,
            );
          }
          if (Number.isNaN(m))
            throw new h(
              `Invalid protocol version: '${f}' is not a number`,
              h.ERR_BAD_OPTION_VALUE,
              t,
            );
          if (m !== 1 && m !== 2)
            throw new h(`Unsupported protocol version '${m}'`, h.ERR_BAD_OPTION_VALUE, t);
          let H = m === 2;
          p && (p = Ox(p));
          let ie = new Od.EventEmitter();
          function J(O) {
            try {
              ie.emit('abort', !O || O.type ? new Me(null, t, T) : O);
            } catch {}
          }
          function Z() {
            M && (clearTimeout(M), (M = null));
          }
          function me(O = r('timeout')) {
            let A = O ? 'timeout of ' + O + 'ms exceeded' : 'timeout exceeded',
              L = r('timeoutErrorMessage');
            return (
              L && (A = L),
              new h(A, i.clarifyTimeoutError ? h.ETIMEDOUT : h.ECONNABORTED, t, T)
            );
          }
          ie.once('abort', s);
          let be = () => {
            (Z(),
              t.cancelToken && t.cancelToken.unsubscribe(J),
              t.signal && t.signal.removeEventListener('abort', J),
              ie.removeAllListeners());
          };
          ((t.cancelToken || t.signal) &&
            (t.cancelToken && t.cancelToken.subscribe(J),
            t.signal && (t.signal.aborted ? J() : t.signal.addEventListener('abort', J))),
            o((O, A) => {
              if (((N = !0), Z(), A)) {
                ((z = !0), be());
                return;
              }
              let { data: L } = O;
              if (L instanceof ye.Readable || L instanceof ye.Duplex) {
                let Y = ye.finished(L, () => {
                  (Y(), be());
                });
              } else be();
            }));
          let ve = bs(r('baseURL'), r('url'), r('allowAbsoluteUrls'), t),
            we = g ? 'http://localhost' : $.hasBrowserEnv ? $.origin : void 0,
            U = new URL(ve, we),
            ke = U.protocol || ic[0];
          if (ke === 'data:') {
            if (k > -1) {
              let A = String(r('url') || ve || '');
              if (Zf(A) > k)
                return s(
                  new h('maxContentLength size of ' + k + ' exceeded', h.ERR_BAD_RESPONSE, t),
                );
            }
            let O;
            if (v !== 'GET')
              return wt(n, s, {
                status: 405,
                statusText: 'method not allowed',
                headers: {},
                config: t,
              });
            try {
              O = Of(r('url'), E === 'blob', { Blob: t.env && t.env.Blob });
            } catch (A) {
              throw h.from(A, h.ERR_BAD_REQUEST, t);
            }
            return k > -1 && (E === 'blob' ? O.size : O.length) > k
              ? s(new h('maxContentLength size of ' + k + ' exceeded', h.ERR_BAD_RESPONSE, t))
              : (E === 'text'
                  ? ((O = O.toString(P)), (!P || P === 'utf8') && (O = u.stripBOM(O)))
                  : E === 'stream' && (O = ye.Readable.from(O)),
                wt(n, s, { data: O, status: 200, statusText: 'OK', headers: new Q(), config: t }));
          }
          if (ic.indexOf(ke) === -1)
            return s(new h('Unsupported protocol ' + ke, h.ERR_BAD_REQUEST, t));
          let ee = Q.from(t.headers).normalize();
          ee.set('User-Agent', 'axios/' + ea, !1);
          let { onUploadProgress: ae, onDownloadProgress: Ue } = t,
            Re = t.maxRate,
            Ce,
            ze;
          if (u.isSpecCompliantForm(c)) {
            let O = ee.getContentType(/boundary=([-_\w\d]{10,70})/i);
            c = Rf(
              c,
              (A) => {
                ee.set(A);
              },
              { tag: `axios-${ea}-boundary`, boundary: (O && O[1]) || void 0 },
            );
          } else if (
            u.isFormData(c) &&
            u.isFunction(c.getHeaders) &&
            c.getHeaders !== Object.prototype.getHeaders
          ) {
            if ((Qc(ee, c.getHeaders(), r('formDataHeaderPolicy')), !ee.hasContentLength()))
              try {
                let O = await ps.promisify(c.getLength).call(c);
                Number.isFinite(O) && O >= 0 && ee.setContentLength(O);
              } catch {}
          } else if (u.isBlob(c) || u.isFile(c))
            (c.size && ee.setContentType(c.type || 'application/octet-stream'),
              ee.setContentLength(c.size || 0),
              (c = ye.Readable.from(Jc(c))));
          else if (c && !u.isStream(c)) {
            if (!Buffer.isBuffer(c))
              if (u.isArrayBuffer(c)) c = Buffer.from(new Uint8Array(c));
              else if (u.isString(c)) c = Buffer.from(c, 'utf-8');
              else
                return s(
                  new h(
                    'Data after transformation must be a string, an ArrayBuffer, a Buffer, or a Stream',
                    h.ERR_BAD_REQUEST,
                    t,
                  ),
                );
            if ((ee.setContentLength(c.length, !1), j > -1 && c.length > j))
              return s(new h('Request body larger than maxBodyLength limit', h.ERR_BAD_REQUEST, t));
          }
          let Bt = u.toFiniteNumber(ee.getContentLength());
          u.isArray(Re) ? ((Ce = Re[0]), (ze = Re[1])) : (Ce = ze = Re);
          let D,
            fe = r('auth');
          if (fe) {
            let O = u.getSafeProp(fe, 'username') || '',
              A = u.getSafeProp(fe, 'password') || '';
            D = O + ':' + A;
          }
          if (!D && (U.username || U.password)) {
            let O = cc(U.username),
              A = cc(U.password);
            D = O + ':' + A;
          }
          D && ee.delete('authorization');
          let xe;
          try {
            xe = xs(U.pathname + U.search, r('params'), r('paramsSerializer')).replace(/^\?/, '');
          } catch (O) {
            return s(h.from(O, h.ERR_BAD_REQUEST, t, null, null, { url: r('url'), exists: !0 }));
          }
          (ee.set(
            'Accept-Encoding',
            u.hasOwnProp(i, 'advertiseZstdAcceptEncoding') && i.advertiseZstdAcceptEncoding === !0
              ? ax
              : cp,
            !1,
          ),
            H && p && (x = Object.assign(Object.create(null), x, { lookup: p })));
          let G = Object.assign(Object.create(null), {
            path: xe,
            method: v,
            headers: fs(ee),
            agents: { http: b, https: w },
            auth: D,
            protocol: ke,
            family: l,
            beforeRedirect: gx,
            beforeRedirects: Object.create(null),
            http2Options: x,
            createConnection: void 0,
          });
          !u.isUndefined(p) && (G.lookup = p);
          let pt = !1;
          if (g) {
            if (typeof g != 'string')
              return s(new h('socketPath must be a string', h.ERR_BAD_OPTION_VALUE, t));
            let O = g,
              A = r('allowedSocketPaths');
            if (A != null) {
              let L = Array.isArray(A) ? A : [A];
              O = fx(g);
              let Y = oc(O);
              if (!L.some((ne) => typeof ne == 'string' && oc(ne) === Y))
                return s(
                  new h(
                    `socketPath "${g}" is not permitted by allowedSocketPaths`,
                    h.ERR_BAD_OPTION_VALUE,
                    t,
                  ),
                );
            }
            G.socketPath = O;
          } else
            ('socketPath' in Object.prototype && (G.socketPath = void 0),
              (G.hostname = U.hostname.startsWith('[') ? U.hostname.slice(1, -1) : U.hostname),
              (G.port = U.port),
              (pt = dp(
                G,
                S,
                ke + '//' + U.hostname + (U.port ? ':' + U.port : '') + G.path,
                !1,
                w,
                b,
                !H,
              )));
          let Fe,
            lt = !1,
            ut = !1,
            ge = $a.test(G.protocol);
          if (
            (!H && S === !1
              ? (rc(G, b, w),
                (G.beforeRedirects.direct = (O) => {
                  rc(O, b, w);
                }))
              : G.agent == null && (G.agent = ge ? w : b),
            H)
          ) {
            if (pt)
              return s(
                new h('HTTP/2 requests with a proxy are not supported', h.ERR_NOT_SUPPORT, t),
              );
            Fe = Ax;
          } else {
            let O = r('transport');
            if (O) (os(G), (Fe = O));
            else if (C === 0) ((Fe = ge ? Da : cs), (lt = !0));
            else {
              ((G.sensitiveHeaders = []), C && (G.maxRedirects = C));
              let A = r('beforeRedirect');
              if ((A && (G.beforeRedirects.config = A), D)) {
                let Y = U.origin,
                  W = D;
                G.beforeRedirects.auth = function (se) {
                  try {
                    new URL(se.href).origin === Y && (se.auth = W);
                  } catch {}
                };
              }
              let L = r('sensitiveHeaders');
              if (L != null) {
                if (!u.isArray(L))
                  return s(
                    new h(
                      'sensitiveHeaders must be an array of strings',
                      h.ERR_BAD_OPTION_VALUE,
                      t,
                    ),
                  );
                let Y = new Set();
                for (let W of L) {
                  if (!u.isString(W))
                    return s(
                      new h(
                        'sensitiveHeaders must be an array of strings',
                        h.ERR_BAD_OPTION_VALUE,
                        t,
                      ),
                    );
                  Y.add(W.toLowerCase());
                }
                Y.size &&
                  ((G.sensitiveHeaders = Array.from(Y)),
                  (G.beforeRedirects.sensitiveHeaders = function (ne, se) {
                    up(ne, se) || lp(ne.headers, Y);
                  }));
              }
              (os(G), (Fe = ge ? sx : nx), (ut = !0));
            }
          }
          (j > -1 ? (G.maxBodyLength = j) : (G.maxBodyLength = 1 / 0),
            (G.insecureHTTPParser = !!r('insecureHTTPParser')));
          let Oe = r('timeout'),
            he,
            dt;
          if (Oe && ((he = `${Oe}`), (dt = parseInt(he, 10)), parseFloat(he) < 0 || dt < 0))
            return s(me(he));
          (c &&
            (ae || Ce) &&
            (u.isStream(c) || (c = ye.Readable.from(c, { objectMode: !1 })),
            (c = ye.pipeline([c, new ka({ maxRate: u.toFiniteNumber(Ce) })], u.noop)),
            ae && c.on('progress', pc(c, Ca(Bt, Pt(Fa(ae, Zi), !1, 3))))),
            (T = Fe.request(G, function (A) {
              if ((Z(), T.destroyed)) return;
              let L = [A];
              if (ut && Oe && A.socket) {
                let oe = A.socket,
                  Xe = function () {
                    A.complete || J(me(he));
                  };
                oe.once('timeout', Xe);
                let Ke = ye.finished(A, () => {
                  (Ke(), oe.removeListener('timeout', Xe));
                });
              }
              let Y = u.toFiniteNumber(A.headers['content-length']);
              if (Ue || ze) {
                let oe = new ka({ maxRate: u.toFiniteNumber(ze) });
                (Ue && oe.on('progress', pc(oe, Ca(Y, Pt(Fa(Ue, Zi), !0, 3)))), L.push(oe));
              }
              let W = A,
                ne = A.req || T;
              if (B !== !1 && A.headers['content-encoding'])
                switch (
                  ((v === 'HEAD' || A.statusCode === 204) && delete A.headers['content-encoding'],
                  (A.headers['content-encoding'] || '').toLowerCase())
                ) {
                  case 'gzip':
                  case 'x-gzip':
                  case 'compress':
                  case 'x-compress':
                    (L.push(Te.createUnzip(Ji)), delete A.headers['content-encoding']);
                    break;
                  case 'deflate':
                    (L.push(new ts()),
                      L.push(Te.createUnzip(Ji)),
                      delete A.headers['content-encoding']);
                    break;
                  case 'br':
                    rp &&
                      (L.push(Te.createBrotliDecompress(ex)), delete A.headers['content-encoding']);
                    break;
                  case 'zstd':
                    ip &&
                      (L.push(Te.createZstdDecompress(tx)), delete A.headers['content-encoding']);
                    break;
                }
              W = L.length > 1 ? ye.pipeline(L, u.noop) : L[0];
              let se = {
                status: A.statusCode,
                statusText: A.statusMessage,
                headers: new Q(A.headers),
                config: t,
                request: ne,
              };
              if (E === 'stream') {
                if (k > -1) {
                  let oe = k,
                    Xe = W;
                  async function* Ke() {
                    let ce = 0;
                    for await (let Xs of Xe) {
                      if (((ce += Xs.length), ce > oe))
                        throw new h(
                          'maxContentLength size of ' + oe + ' exceeded',
                          h.ERR_BAD_RESPONSE,
                          t,
                          ne,
                        );
                      yield Xs;
                    }
                  }
                  W = ye.Readable.from(Ke(), { objectMode: !1 });
                }
                ((se.data = W), wt(n, s, se));
              } else {
                let oe = [],
                  Xe = 0;
                (W.on('data', function (ce) {
                  (oe.push(ce),
                    (Xe += ce.length),
                    k > -1 &&
                      Xe > k &&
                      ((z = !0),
                      W.destroy(),
                      J(
                        new h(
                          'maxContentLength size of ' + k + ' exceeded',
                          h.ERR_BAD_RESPONSE,
                          t,
                          ne,
                        ),
                      )));
                }),
                  W.on('aborted', function () {
                    if (z) return;
                    let ce = new h('stream has been aborted', h.ERR_BAD_RESPONSE, t, ne, se);
                    (W.destroy(ce), s(ce));
                  }),
                  W.on('error', function (ce) {
                    z || s(h.from(ce, null, t, ne, se));
                  }),
                  W.on('end', function () {
                    try {
                      let ce = oe.length === 1 ? oe[0] : Buffer.concat(oe);
                      (E !== 'arraybuffer' &&
                        ((ce = ce.toString(P)), (!P || P === 'utf8') && (ce = u.stripBOM(ce))),
                        (se.data = ce));
                    } catch (ce) {
                      return s(h.from(ce, null, t, se.request, se));
                    }
                    wt(n, s, se);
                  }));
              }
              ie.once('abort', (oe) => {
                W.destroyed || (W.emit('error', oe), W.destroy());
              });
            })),
            ie.once('abort', (O) => {
              T.close ? T.close() : T.destroy(O);
            }),
            T.on('error', function (A) {
              s(h.from(A, null, t, T));
            }));
          let We = new Set(),
            Ie = !!r('timeout');
          if (
            (T.on('socket', function (A) {
              if (
                (typeof A.setKeepAlive == 'function' && A.setKeepAlive(!0, 1e3 * 60), !lt && !H)
              ) {
                let L = A.listeners('timeout').filter((Y) => Y === A.destroy).length;
                (A[Qt] && A.removeListener('free', A[Qt]),
                  (A[Qt] = function () {
                    (this.listeners('timeout').filter((ne) => ne === this.destroy).length > L &&
                      this.removeListener('timeout', this.destroy),
                      delete this[Qt]);
                  }),
                  A.once('free', A[Qt]));
              }
              (ut && !Ie && typeof A.setTimeout == 'function' && A.setTimeout(0),
                A[ec] || (A.on('error', rx), A.on('free', ox), (A[ec] = !0)),
                (A[Zt] = T),
                We.add(A));
            }),
            T.once('close', function () {
              Z();
              for (let A of We) A[Zt] === T && (A[Zt] = null);
              We.clear();
            }),
            Oe)
          ) {
            let O = dt;
            if (!Number.isFinite(O)) {
              J(
                new h(
                  'error trying to parse `config.timeout` to int',
                  h.ERR_BAD_OPTION_VALUE,
                  t,
                  T,
                ),
              );
              return;
            }
            let A = function () {
              N || J(me(he));
            };
            (lt && O > 0 && (M = setTimeout(A, O)), T.setTimeout(O, A));
          } else ut || T.setTimeout(0);
          if (u.isStream(c)) {
            let O = !1,
              A = !1;
            (c.on('end', () => {
              O = !0;
            }),
              c.once('error', (Y) => {
                ((A = !0), T.destroy(Y));
              }),
              c.on('close', () => {
                !O && !A && J(new Me('Request stream has been aborted', t, T));
              }));
            let L = c;
            if (j > -1) {
              let Y = j,
                W = 0;
              ((L = ye.pipeline(
                [
                  c,
                  new ye.Transform({
                    transform(ne, se, oe) {
                      if (((W += ne.length), W > Y))
                        return oe(
                          new h(
                            'Request body larger than maxBodyLength limit',
                            h.ERR_BAD_REQUEST,
                            t,
                            T,
                          ),
                        );
                      oe(null, ne);
                    },
                  }),
                ],
                u.noop,
              )),
                L.on('error', (ne) => {
                  T.destroyed || T.destroy(ne);
                }));
            }
            L.pipe(T);
          } else (c && T.write(c), T.end());
        });
      },
    dc = (e) => {
      try {
        return decodeURIComponent(e);
      } catch {
        return e;
      }
    },
    mp = $.hasStandardBrowserEnv
      ? {
          write(e, t, a, n, s, o, r) {
            if (typeof document > 'u') return;
            let i = [`${e}=${encodeURIComponent(t)}`];
            (u.isNumber(a) && i.push(`expires=${new Date(a).toUTCString()}`),
              u.isString(n) && i.push(`path=${n}`),
              u.isString(s) && i.push(`domain=${s}`),
              o === !0 && i.push('secure'),
              u.isString(r) && i.push(`SameSite=${r}`),
              (document.cookie = i.join('; ')));
          },
          read(e) {
            if (typeof document > 'u') return null;
            let t = document.cookie;
            if (!t) return null;
            let a = t.split(';');
            for (let n = 0; n < a.length; n++) {
              let s = a[n].replace(/^\s+/, ''),
                o = s.indexOf('=');
              if (o !== -1 && s.slice(0, o) === e) return dc(s.slice(o + 1));
            }
            return null;
          },
          async readAsync(e) {
            try {
              let t = typeof window < 'u' && window.cookieStore;
              if (t && u.isFunction(t.get)) {
                let a = await t.get(e);
                return a ? dc(a.value) : null;
              }
            } catch {}
            return this.read(e);
          },
          remove(e) {
            this.write(e, '', Date.now() - 864e5, '/');
          },
        }
      : {
          write() {},
          read() {
            return null;
          },
          async readAsync() {
            return null;
          },
          remove() {},
        },
    Ex = $.hasStandardBrowserEnv
      ? ((e) => (t) => (
          (t = new URL(t, document.baseURI || $.origin)),
          e.protocol === t.protocol && e.host === t.host && e.port === t.port
        ))(new URL($.origin))
      : () => !0;
  function _x(e) {
    let t = [{ value: e }],
      a = new WeakSet(),
      n = new WeakSet();
    for (; t.length;) {
      let { value: s, done: o } = t.pop();
      if (!u.isPlainObject(s) && !u.isArray(s)) continue;
      if (o) {
        a.delete(s);
        continue;
      }
      if (a.has(s)) throw new h('Circular reference detected in params', h.ERR_BAD_OPTION_VALUE);
      if (n.has(s)) continue;
      (n.add(s), a.add(s), t.push({ value: s, done: !0 }));
      let r = Object.keys(s);
      (Object.getOwnPropertySymbols &&
        Object.getOwnPropertyDescriptor &&
        Object.getOwnPropertySymbols(s).forEach((i) => {
          let c = Object.getOwnPropertyDescriptor(s, i);
          c && c.enumerable && r.push(i);
        }),
        r.forEach((i) => {
          if (i === '__proto__' || i === 'constructor' || i === 'prototype') {
            let c = Object.getOwnPropertyDescriptor(s, i);
            c && u.hasOwnProp(c, 'value') && t.push({ value: c.value });
          } else t.push({ value: s[i] });
        }));
    }
  }
  var { propertyIsEnumerable: Rx } = Object.prototype,
    mc = (e) => (e instanceof Q ? { ...e } : e),
    Na = (e) =>
      Object.getOwnPropertySymbols && Object.getOwnPropertyDescriptor
        ? Object.keys(e).concat(
            Object.getOwnPropertySymbols(e).filter((t) => {
              let a = Object.getOwnPropertyDescriptor(e, t);
              return a && a.enumerable;
            }),
          )
        : Object.keys(e),
    Tx = (e, t) => {
      let a = Na(e),
        n = Na(t);
      if (a.length === 0) return n;
      for (let s = 0, o = n.length; s < o; s++) Rx.call(e, n[s]) || a.push(n[s]);
      return a;
    };
  function jx(e, t) {
    let a = [],
      n = new WeakMap(),
      s = {};
    function o(i, c) {
      if (!u.isPlainObject(c)) return u.isArray(c) ? c.slice() : c;
      let p = u.isPlainObject(i) ? i : s,
        l = n.get(c);
      if ((l || ((l = new WeakMap()), n.set(c, l)), l.has(p))) return l.get(p);
      let m = {};
      return (l.set(p, m), a.push({ base: p, source: c, result: m }), m);
    }
    let r = u.isUndefined(t) ? o(void 0, e) : o(e, t);
    for (; a.length;) {
      let { base: i, source: c, result: p } = a.pop(),
        l = new Set(Na(i)),
        m = new Set(Na(c));
      new Set([...l, ...m]).forEach((x) => {
        if (x === '__proto__' || x === 'constructor' || x === 'prototype') return;
        let S = m.has(x),
          b = S ? c[x] : void 0,
          w = (!S || u.isPlainObject(b)) && l.has(x) ? i[x] : void 0;
        p[x] = S ? o(w, b) : o(void 0, w);
      });
    }
    return (_x(r), r);
  }
  function Ge(e, t, a, n) {
    return u.isPlainObject(e) && u.isPlainObject(t)
      ? u.merge.call({ caseless: n }, e, t)
      : u.isPlainObject(t)
        ? u.merge({}, t)
        : u.isArray(t)
          ? t.slice()
          : t;
  }
  function fp(e, t, a, n) {
    if (u.isUndefined(t)) {
      if (!u.isUndefined(e)) return Ge(void 0, e, a, n);
    } else return Ge(e, t, a, n);
  }
  function Gn(e, t) {
    if (!u.isUndefined(t)) return Ge(void 0, t);
  }
  function X(e, t) {
    if (u.isUndefined(t)) {
      if (!u.isUndefined(e)) return Ge(void 0, e);
    } else return Ge(void 0, t);
  }
  function Ux(e, t, a) {
    let n = u.hasOwnProp(t, 'transitional') ? t.transitional : void 0;
    if (!u.isUndefined(n))
      if (u.isPlainObject(n)) {
        if (u.hasOwnProp(n, a)) return n[a];
      } else return;
    let s = u.hasOwnProp(e, 'transitional') ? e.transitional : void 0;
    if (u.isPlainObject(s) && u.hasOwnProp(s, a)) return s[a];
  }
  function rs(e, t, a, n, s) {
    if (u.hasOwnProp(s, a)) return Ge(e, t);
    if (u.hasOwnProp(n, a)) return Ge(void 0, e);
  }
  function Ix(e, t, a) {
    return fp(mc(e), mc(t), a, !0);
  }
  var Bx = Object.freeze({
      __proto__: null,
      value: Object.prototype.hasOwnProperty,
      enumerable: !1,
      writable: !0,
      configurable: !0,
    }),
    fc = {
      url: Gn,
      method: Gn,
      data: Gn,
      baseURL: X,
      transformRequest: X,
      transformResponse: X,
      params: jx,
      paramsSerializer: X,
      timeout: X,
      timeoutErrorMessage: X,
      withCredentials: X,
      withXSRFToken: X,
      adapter: X,
      responseType: X,
      xsrfCookieName: X,
      xsrfHeaderName: X,
      onUploadProgress: X,
      onDownloadProgress: X,
      decompress: X,
      maxContentLength: X,
      maxBodyLength: X,
      beforeRedirect: X,
      transport: X,
      httpAgent: X,
      httpsAgent: X,
      cancelToken: X,
      socketPath: X,
      allowedSocketPaths: X,
      responseEncoding: X,
      validateStatus: rs,
      headers: Ix,
    };
  function rt(e, t) {
    return xp(e, t, !1);
  }
  function kx(e, t, a) {
    let n = xp(e, t, !0);
    return ((n.url = a), n);
  }
  function xp(e, t, a) {
    ((e = e || {}), (t = t || {}));
    let n = Object.create(null);
    Object.defineProperty(n, 'hasOwnProperty', Bx);
    let s = Tx(e, t);
    for (let o = 0, r = s.length; o < r; o++) {
      let i = s[o];
      if (i === '__proto__' || i === 'constructor' || i === 'prototype' || (a && i === 'url'))
        continue;
      let c = u.hasOwnProp(fc, i) ? fc[i] : fp,
        p = u.hasOwnProp(e, i) ? e[i] : void 0,
        l = u.hasOwnProp(t, i) ? t[i] : void 0,
        m = c === rs ? c(p, l, i, e, t) : c(p, l, i);
      (u.isUndefined(m) && c !== rs) || (n[i] = m);
    }
    return (
      u.hasOwnProp(t, 'validateStatus') &&
        u.isUndefined(t.validateStatus) &&
        Ux(e, t, 'validateStatusUndefinedResolves') === !1 &&
        (u.hasOwnProp(e, 'validateStatus')
          ? (n.validateStatus = Ge(void 0, e.validateStatus))
          : delete n.validateStatus),
      n
    );
  }
  var xc = (e) =>
      encodeURIComponent(e).replace(/%([0-9A-F]{2})/gi, (t, a) =>
        String.fromCharCode(parseInt(a, 16)),
      ),
    Cx = (e) => mp.read(e);
  function hp(e, t = Cx) {
    let a = rt({}, e),
      n = (x) => (u.hasOwnProp(a, x) ? a[x] : void 0),
      s = n('data'),
      o = n('withXSRFToken'),
      r = n('xsrfHeaderName'),
      i = n('xsrfCookieName'),
      c = n('headers'),
      p = n('auth'),
      l = n('baseURL'),
      m = n('allowAbsoluteUrls'),
      f = n('url');
    if (
      ((a.headers = c = Q.from(c)),
      (a.url = xs(bs(l, f, m, a), n('params'), n('paramsSerializer'))),
      p)
    ) {
      let x = u.getSafeProp(p, 'username') || '',
        S = u.getSafeProp(p, 'password') || '',
        b = n('transitional'),
        w = b && u.hasOwnProp(b, 'encodeBasicAuthUsername') && b.encodeBasicAuthUsername === !0;
      try {
        c.set('Authorization', 'Basic ' + btoa((w ? xc(x) : x) + ':' + (S ? xc(S) : '')));
      } catch (E) {
        throw h.from(E, h.ERR_BAD_OPTION_VALUE, e);
      }
    }
    if (u.isFormData(s)) {
      let x = u.getSafeProp(s, 'getHeaders');
      $.hasStandardBrowserEnv || $.hasStandardBrowserWebWorkerEnv || u.isReactNative(s)
        ? c.setContentType(void 0)
        : u.isFunction(x) && Qc(c, x.call(s), n('formDataHeaderPolicy'));
    }
    if (
      $.hasStandardBrowserEnv &&
      (u.isFunction(o) && (o = o(a)), o === !0 || (o == null && Ex(a.url)))
    ) {
      let S = r && i && t(i);
      S && c.set(r, S);
    }
    return a;
  }
  var Fx = typeof XMLHttpRequest < 'u',
    Lx =
      Fx &&
      function (e) {
        return new Promise(function (a, n) {
          let s;
          try {
            let B = $.hasStandardBrowserEnv && typeof window < 'u' && window.cookieStore;
            s = B && u.isFunction(B.get);
          } catch {}
          let o,
            r = hp(e, s ? (B) => ((o = B), null) : void 0),
            i = r.data,
            c = Q.from(r.headers).normalize(),
            { responseType: p, onUploadProgress: l, onDownloadProgress: m } = r,
            f,
            x,
            S,
            b,
            w,
            E,
            P;
          function g() {
            clearTimeout(x);
            try {
              w && w();
            } catch (B) {
              setTimeout(() => {
                throw B;
              });
            }
            try {
              E && E();
            } catch (B) {
              setTimeout(() => {
                throw B;
              });
            }
            (v &&
              (b && v.removeEventListener('progress', b),
              v.upload &&
                (S && v.upload.removeEventListener('progress', S),
                w && v.upload.removeEventListener('loadend', w))),
              r.cancelToken && r.cancelToken.unsubscribe(f),
              r.signal && r.signal.removeEventListener('abort', f));
          }
          let v = new XMLHttpRequest();
          (v.open(r.method.toUpperCase(), r.url, !0), (v.timeout = r.timeout));
          function C(B) {
            if (!v) return;
            if (
              v.status === 0 &&
              (Ta(Kc(r.url)) || Ta($.origin)) !== 'file' &&
              !(v.responseURL && v.responseURL.startsWith('file:'))
            ) {
              (n(new h('Request aborted', h.ECONNABORTED, e, v)), g(), (v = null));
              return;
            }
            try {
              B ? P && P(B) : E && E();
            } catch (M) {
              setTimeout(() => {
                throw M;
              });
            }
            if (!v) return;
            let N = Q.from('getAllResponseHeaders' in v && v.getAllResponseHeaders()),
              T = {
                data: !p || p === 'text' || p === 'json' ? v.responseText : v.response,
                status: v.status,
                statusText: v.statusText,
                headers: N,
                config: e,
                request: v,
              };
            (wt(
              function (H) {
                (a(H), g());
              },
              function (H) {
                (n(H), g());
              },
              T,
            ),
              (v = null));
          }
          if (
            ('onloadend' in v
              ? (v.onloadend = C)
              : (v.onreadystatechange = function () {
                  !v ||
                    v.readyState !== 4 ||
                    (v.status === 0 && !(v.responseURL && v.responseURL.startsWith('file:'))) ||
                    setTimeout(C);
                }),
            (v.onabort = function () {
              v && (n(new h('Request aborted', h.ECONNABORTED, e, v)), g(), (v = null));
            }),
            (v.onerror = function (N) {
              let z = N && N.message ? N.message : 'Network Error',
                T = new h(z, h.ERR_NETWORK, e, v);
              ((T.event = N || null), n(T), g(), (v = null));
            }),
            (v.ontimeout = function () {
              if (!v) return;
              let N = r.timeout ? 'timeout of ' + r.timeout + 'ms exceeded' : 'timeout exceeded',
                z = r.transitional || Ha;
              (r.timeoutErrorMessage && (N = r.timeoutErrorMessage),
                n(new h(N, z.clarifyTimeoutError ? h.ETIMEDOUT : h.ECONNABORTED, e, v)),
                g(),
                (v = null));
            }),
            i === void 0 && c.setContentType(null),
            u.isUndefined(r.withCredentials) || (v.withCredentials = !!r.withCredentials),
            p && p !== 'json' && (v.responseType = r.responseType),
            m && (([b, E, P] = Pt(m, !0)), v.addEventListener('progress', b)),
            l &&
              v.upload &&
              (([S, w] = Pt(l)),
              v.upload.addEventListener('progress', S),
              v.upload.addEventListener('loadend', w)),
            r.cancelToken || r.signal)
          ) {
            if (
              ((f = (B) => {
                if (!v) return;
                n(!B || B.type ? new Me(null, e, v) : B);
                let N = v;
                (g(), (v = null), N.abort());
              }),
              r.cancelToken && r.cancelToken.subscribe(f),
              !v)
            )
              return;
            r.signal && (r.signal.aborted ? f() : r.signal.addEventListener('abort', f));
          }
          if (!v) return;
          let j = Ta(r.url);
          if (j && !$.protocols.includes(j)) {
            (n(new h('Unsupported protocol ' + j + ':', h.ERR_BAD_REQUEST, e)), g());
            return;
          }
          let k = () => {
            v &&
              ('setRequestHeader' in v &&
                u.forEach(fs(c), function (N, z) {
                  v.setRequestHeader(z, N);
                }),
              v.send(i || null));
          };
          if (o) {
            let B =
                typeof performance < 'u' && u.isFunction(performance.now)
                  ? () => performance.now()
                  : Date.now,
              N = v.timeout > 0 ? B() + Number(v.timeout) : void 0,
              z = () => {
                if (!v) return;
                let T = v;
                (T.ontimeout(), T.abort());
              };
            if (N !== void 0) {
              let T = () => {
                let M = N - B();
                M > 0 ? (x = setTimeout(T, Math.min(M, 2147483647))) : z();
              };
              T();
            }
            mp.readAsync(o)
              .then((T) => {
                if (v) {
                  if (N !== void 0 && B() >= N) {
                    z();
                    return;
                  }
                  if (T) {
                    let M = u.hasOwnProp(r, 'xsrfHeaderName') && r.xsrfHeaderName;
                    c.set(M, T);
                  }
                  k();
                }
              })
              .catch((T) => {
                v && (n(h.from(T, null, e, v)), g(), (v = null));
              });
          } else k();
        });
      },
    Nx = (e, t) => {
      if (((e = e ? e.filter(Boolean) : []), !t && !e.length)) return;
      let a = new AbortController(),
        n = !1,
        s = function (c) {
          if (!n) {
            ((n = !0), r());
            let p = c instanceof Error ? c : this.reason;
            a.abort(p instanceof h ? p : new Me(p instanceof Error ? p.message : p));
          }
        },
        o =
          t &&
          setTimeout(() => {
            ((o = null), s(new h(`timeout of ${t}ms exceeded`, h.ETIMEDOUT)));
          }, t),
        r = () => {
          e &&
            (o && clearTimeout(o),
            (o = null),
            e.forEach((c) => {
              let p = u.getSafeProp(c, 'unsubscribe');
              u.isFunction(p) ? p.call(c, s) : c.removeEventListener('abort', s);
            }),
            (e = null));
        };
      e.forEach((c) => {
        if (!n) {
          if (c.aborted) {
            s.call(c);
            return;
          }
          c.addEventListener('abort', s, { once: !0 });
        }
      });
      let { signal: i } = a;
      return ((i.unsubscribe = () => u.asap(r)), i);
    },
    Dx = function* (e, t) {
      let a = e.byteLength;
      if (a < t) {
        yield e;
        return;
      }
      let n = 0,
        s;
      for (; n < a;) ((s = n + t), yield e.slice(n, s), (n = s));
    },
    Vx = async function* (e, t) {
      for await (let a of qx(e)) yield* Dx(a, t);
    },
    qx = async function* (e) {
      if (e[Symbol.asyncIterator]) {
        yield* e;
        return;
      }
      let t = e.getReader();
      try {
        for (;;) {
          let { done: a, value: n } = await t.read();
          if (a) break;
          yield n;
        }
      } finally {
        await t.cancel();
      }
    },
    hc = (e, t, a, n) => {
      let s = Vx(e, t),
        o = 0,
        r,
        i = (c) => {
          r || ((r = !0), n && n(c));
        };
      return new ReadableStream(
        {
          async pull(c) {
            try {
              let { done: p, value: l } = await s.next();
              if (p) {
                (i(), c.close());
                return;
              }
              let m = l.byteLength;
              if (a) {
                let f = (o += m);
                a(f);
              }
              c.enqueue(new Uint8Array(l));
            } catch (p) {
              throw (s.return().catch(() => {}), i(p), p);
            }
          },
          cancel(c) {
            return (i(c), s.return());
          },
        },
        { highWaterMark: 2 },
      );
    },
    $e = `\r
`,
    bc = (e) => String(e).replace(/\r\n|\r|\n/g, $e),
    vc = (e) =>
      String(e).replace(/[\r\n"]/g, (t) =>
        t === '\r'
          ? '%0D'
          : t ===
              `
`
            ? '%0A'
            : '%22',
      ),
    Jt = (e, t) => {
      let a = 0;
      for (let n = 0; n < e.length; n++) {
        let s = e.charCodeAt(n);
        t && (s === 13 || s === 10)
          ? (s === 13 && e.charCodeAt(n + 1) === 10 && n++, (a += 2))
          : s < 128
            ? a++
            : s < 2048
              ? (a += 2)
              : s >= 55296 &&
                  s <= 56319 &&
                  e.charCodeAt(n + 1) >= 56320 &&
                  e.charCodeAt(n + 1) <= 57343
                ? ((a += 4), n++)
                : (a += 3);
      }
      return a;
    },
    At = class extends TypeError {
      constructor(t, a) {
        (super(t), (this.name = 'FormDataError'), (this.reason = a));
      }
    };
  function Mx(e, t, a, n, s) {
    if (!u.isFunction(t)) throw new At('Blob is not supported', 'blob');
    if (!u.isString(s) || !/^[A-Za-z0-9'()+_,./:=? -]{1,70}$/.test(s) || / $/.test(s))
      throw new At('Invalid multipart boundary', 'boundary');
    let o = '--' + s + '--' + $e,
      r = o.length,
      i = [],
      c = (l) => {
        if (r + l > a) throw n();
      };
    c(0);
    for (let [l, m] of e) {
      let f = u.isString(m),
        x = f ? Jt(m, !0) : m.size;
      if (!Number.isFinite(x) || x < 0) throw new At('Unsupported FormData part size', 'part');
      c(x + Jt(l, !0) + (!f && m.name ? Jt(m.name, !1) : 0) + (!f && m.type ? Jt(m.type, !1) : 0));
      let S = '--' + s + $e + 'Content-Disposition: form-data; name="' + vc(bc(l)) + '"';
      (f ||
        (S +=
          '; filename="' +
          vc(u.isString(m.name) ? m.name : 'blob') +
          '"' +
          $e +
          'Content-Type: ' +
          String(m.type || 'application/octet-stream').replace(/[\r\n]/g, '')),
        (S += $e + $e));
      let b = Jt(S, !1) + x + $e.length;
      (c(b), (r += b), i.push({ header: S, value: m, isString: f }));
    }
    let p = [];
    for (let l of i) p.push(l.header, l.isString ? bc(l.value) : l.value, $e);
    return (p.push(o), new t(p, { type: 'multipart/form-data; boundary=' + s }));
  }
  function zx(e, t, a, n, s) {
    if (!u.isFunction(t)) throw new h('Blob is not supported', h.ERR_NOT_SUPPORT);
    if (s === void 0)
      if (u.isFunction($.generateString)) s = 'axios-' + $.generateString(36, '0123456789abcdef');
      else {
        let o = u.global.crypto;
        if (!o || !u.isFunction(o.getRandomValues))
          throw new h('Random byte generation is not supported', h.ERR_NOT_SUPPORT);
        let r = new Uint8Array(18);
        (o.getRandomValues(r),
          (s = 'axios-' + Array.from(r, (i) => ('0' + i.toString(16)).slice(-2)).join('')));
      }
    try {
      return Mx(e, t, a, n, s);
    } catch (o) {
      if (o instanceof At) {
        let r = o.reason === 'boundary' ? h.ERR_BAD_OPTION_VALUE : h.ERR_BAD_REQUEST;
        throw new h(o.message, r);
      }
      throw o;
    }
  }
  var gc = 64 * 1024,
    yc = {
      cache: 'default',
      redirect: 'follow',
      referrer: 'about:client',
      referrerPolicy: '',
      mode: 'cors',
      integrity: '',
      keepalive: !1,
      priority: 'auto',
      window: null,
    },
    { isFunction: Ot } = u,
    Hx = (e) =>
      encodeURIComponent(e).replace(/%([0-9A-F]{2})/gi, (t, a) =>
        String.fromCharCode(parseInt(a, 16)),
      ),
    Sc = (e) => {
      if (!u.isString(e)) return e;
      try {
        return decodeURIComponent(e);
      } catch {
        return e;
      }
    },
    Pa = (e, ...t) => {
      try {
        return !!e(...t);
      } catch {
        return !1;
      }
    },
    wc = (e) => {
      if (!u.isString(e) || !/^multipart\/form-data(?:\s*;|$)/i.test(e.trim())) return;
      let t = Q.parseParameters(e);
      return u.hasOwnProp(t, 'boundary') && t.boundary !== '' ? t.boundary : void 0;
    },
    bp = (e) => {
      try {
        if (e !== null && (typeof e == 'object' || typeof e == 'function')) {
          let t = e.then;
          Ot(t) && t.call(e, void 0, u.noop);
        }
      } catch {}
    },
    $x = (e) => {
      if (e != null)
        try {
          let t = e.cancel;
          Ot(t) && bp(t.call(e));
        } catch {}
    },
    Gx = (e) => {
      let t = e.indexOf('://'),
        a = e;
      return (t !== -1 && (a = a.slice(t + 3)), a.includes('@') || a.includes(':'));
    },
    Yx = (e) => {
      let t = u.global !== void 0 && u.global !== null ? u.global : globalThis,
        { ReadableStream: a, TextEncoder: n } = t;
      e = u.merge.call(
        { skipUndefined: !0 },
        { Request: t.Request, Response: t.Response, Blob: t.Blob },
        e,
      );
      let s = u.hasOwnProp(e, 'fetch') ? e.fetch : void 0,
        { Request: o, Response: r, Blob: i } = e,
        c = s ? Ot(s) : typeof fetch == 'function',
        p = Ot(o),
        l = Ot(r);
      if (!c) return !1;
      let m = c && Ot(a),
        f =
          c &&
          (typeof n == 'function'
            ? (
                (g) => (v) =>
                  g.encode(v)
              )(new n())
            : async (g) => new Uint8Array(await new o(g).arrayBuffer())),
        x =
          p &&
          m &&
          Pa(() => {
            let g = !1,
              v = new o($.origin, {
                body: new a(),
                method: 'POST',
                get duplex() {
                  return ((g = !0), 'half');
                },
              }),
              C = v.headers.has('Content-Type');
            return (v.body != null && bp(v.body.cancel()), g && !C);
          }),
        S =
          l &&
          m &&
          Pa(() => {
            let g = new r('').body;
            try {
              return u.isReadableStream(g);
            } finally {
              $x(g);
            }
          }),
        b = Object.assign(Object.create(null), yc);
      p &&
        !Pa(() => new o($.origin, b)) &&
        (delete b.cache, Pa(() => new o($.origin, b)) || (b.cache = yc.cache));
      let w = { stream: S && ((g) => g.body) };
      c &&
        ['text', 'arrayBuffer', 'blob', 'formData', 'stream'].forEach((g) => {
          !w[g] &&
            (w[g] = (v, C) => {
              let j = v && v[g];
              if (j) return j.call(v);
              throw new h(`Response type '${g}' is not supported`, h.ERR_NOT_SUPPORT, C);
            });
        });
      let E = async (g) => {
          if (g == null) return 0;
          if (u.isBlob(g)) return g.size;
          if (u.isArrayBufferView(g) || u.isArrayBuffer(g)) return g.byteLength;
          if ((u.isURLSearchParams(g) && (g = g + ''), u.isString(g)))
            return (await f(g)).byteLength;
        },
        P = async (g, v) => {
          let C = u.toFiniteNumber(g.getContentLength());
          return C ?? E(v);
        };
      return async (g) => {
        let {
            url: v,
            method: C,
            data: j,
            signal: k,
            cancelToken: B,
            timeout: N,
            onDownloadProgress: z,
            onUploadProgress: T,
            responseType: M,
            headers: H,
            withCredentials: ie = 'same-origin',
            fetchOptions: J,
            maxContentLength: Z,
            maxBodyLength: me,
            maxRedirects: be,
          } = hp(g),
          ve = u.isNumber(Z) && Z > -1,
          we = u.isNumber(me) && me > -1,
          U = (D) => (u.hasOwnProp(g, D) ? g[D] : void 0),
          ke = s || fetch;
        M = M ? (M + '').toLowerCase() : 'text';
        let ee = Nx([k, B && B.toAbortSignal()], N),
          ae = null,
          Ue =
            ee &&
            ee.unsubscribe &&
            (() => {
              ee.unsubscribe();
            }),
          Re,
          Ce = null,
          ze = null,
          Bt = () =>
            new h('Request body larger than maxBodyLength limit', h.ERR_BAD_REQUEST, g, ae);
        try {
          let D,
            fe = U('auth');
          if (fe) {
            let O = u.getSafeProp(fe, 'username') || '',
              A = u.getSafeProp(fe, 'password') || '';
            D = { username: O, password: A };
          }
          let xe;
          if (Gx(v)) {
            if (((xe = new URL(v, $.origin)), !D && (xe.username || xe.password))) {
              let O = Sc(xe.username),
                A = Sc(xe.password);
              D = { username: O, password: A };
            }
            (xe.username || xe.password) && ((xe.username = ''), (xe.password = ''), (v = xe.href));
          }
          if (
            (D &&
              (H.delete('authorization'),
              H.set(
                'Authorization',
                'Basic ' + btoa(Hx((D.username || '') + ':' + (D.password || ''))),
              )),
            ve && xe && xe.protocol === 'data:' && Jf(xe.href) > Z)
          )
            throw new h('maxContentLength size of ' + Z + ' exceeded', h.ERR_BAD_RESPONSE, g, ae);
          let G = u.isSpecCompliantForm(j) && Q.from(U('headers')).getContentType(),
            pt = wc(G);
          if (
            (u.isSpecCompliantForm(j) &&
              C !== 'get' &&
              C !== 'head' &&
              (we || (T && x) || pt !== void 0) &&
              ((j = zx(j, i, we ? me : 1 / 0, Bt, pt)),
              H.setContentType(pt === void 0 ? j.type : G),
              (Re = j.size)),
            we && C !== 'get' && C !== 'head')
          ) {
            let O = await E(j);
            if (typeof O == 'number' && isFinite(O) && ((Re = O), O > me)) throw Bt();
          }
          let Fe = we && (u.isReadableStream(j) || u.isStream(j)),
            lt = (O, A, L) =>
              hc(
                O,
                gc,
                (Y) => {
                  if (we && Y > me) throw (Ce = Bt());
                  A && A(Y);
                },
                L,
              );
          if (x && C !== 'get' && C !== 'head' && (T || Fe)) {
            if (((Re = Re ?? (await P(H, j))), Re !== 0 || Fe)) {
              let O = new o(v, { method: 'POST', body: j, duplex: 'half' }),
                A;
              if (
                (u.isFormData(j) && (A = O.headers.get('content-type')) && H.setContentType(A),
                O.body)
              ) {
                let [L, Y] = (T && Ca(Re, Pt(Fa(T)))) || [];
                j = lt(O.body, L, Y);
              }
            }
          } else if (Fe && !p && m && C !== 'get' && C !== 'head') j = lt(j);
          else if (Fe && p && !x && C !== 'get' && C !== 'head')
            throw new h(
              'Stream request bodies are not supported by the current fetch implementation',
              h.ERR_NOT_SUPPORT,
              g,
              ae,
            );
          u.isString(ie) || (ie = ie ? 'include' : 'omit');
          let ut = p && 'credentials' in o.prototype;
          (u.isFormData(j) && wc(H.getContentType()) === void 0 && H.delete('content-type'),
            !$.hasStandardBrowserEnv &&
              !$.hasStandardBrowserWebWorkerEnv &&
              H.set('User-Agent', 'axios/' + ea, !1));
          let ge = J == null ? J : Object.assign(Object.create(null), J);
          ge &&
            (delete ge.body,
            delete ge.headers,
            delete ge.method,
            delete ge.signal,
            delete ge.duplex,
            delete ge.credentials);
          let Oe = Object.assign(Object.create(null), ge, {
            signal: ee,
            method: C.toUpperCase(),
            headers: fs(H.normalize()),
            body: j,
            duplex: 'half',
            credentials: ut ? ie : void 0,
          });
          (p &&
            (u.forEach(b, (O, A) => {
              Oe[A] === void 0 && (Oe[A] = O);
            }),
            Oe.signal === void 0 && (Oe.signal = null),
            Oe.body === void 0 && (Oe.body = null)),
            be === 0 && ((Oe.redirect = 'manual'), ge && (ge.redirect = 'manual')),
            (ae = p && new o(v, Oe)));
          let he = await (p ? ke(ae, ge) : ke(v, Oe)),
            dt = Q.from(he.headers);
          if (ve) {
            let O = u.toFiniteNumber(dt.getContentLength());
            if (O != null && O > Z)
              throw new h('maxContentLength size of ' + Z + ' exceeded', h.ERR_BAD_RESPONSE, g, ae);
          }
          let We = S && (M === 'stream' || M === 'response');
          if (S && he.body && (z || ve || (We && Ue))) {
            let O = {};
            ['status', 'statusText', 'headers'].forEach((se) => {
              O[se] = he[se];
            });
            let A = u.toFiniteNumber(dt.getContentLength()),
              [L, Y] = (z && Ca(A, Pt(Fa(z), !0))) || [],
              W = 0,
              ne = (se) => {
                if (ve && ((W = se), W > Z))
                  throw (ze = new h(
                    'maxContentLength size of ' + Z + ' exceeded',
                    h.ERR_BAD_RESPONSE,
                    g,
                    ae,
                  ));
                L && L(se);
              };
            he = new r(
              hc(he.body, gc, ne, () => {
                (Y && Y(), Ue && Ue());
              }),
              O,
            );
          }
          M = M || 'text';
          let Ie = await w[u.findKey(w, M) || 'text'](he, g);
          if (ve && !S && !We) {
            let O;
            if (
              (Ie != null &&
                (typeof Ie.byteLength == 'number'
                  ? (O = Ie.byteLength)
                  : typeof Ie.size == 'number'
                    ? (O = Ie.size)
                    : typeof Ie == 'string' &&
                      (O = typeof n == 'function' ? new n().encode(Ie).byteLength : Ie.length)),
              typeof O == 'number' && O > Z)
            )
              throw new h('maxContentLength size of ' + Z + ' exceeded', h.ERR_BAD_RESPONSE, g, ae);
          }
          return (
            !We && Ue && Ue(),
            await new Promise((O, A) => {
              wt(O, A, {
                data: Ie,
                headers: Q.from(he.headers),
                status: he.status,
                statusText: he.statusText,
                config: g,
                request: ae,
              });
            })
          );
        } catch (D) {
          if ((Ue && Ue(), ee && ee.aborted && ee.reason instanceof h)) {
            let fe = ee.reason;
            throw (
              (fe.config = g),
              ae && (fe.request = ae),
              D !== fe &&
                Object.defineProperty(fe, 'cause', {
                  __proto__: null,
                  value: D,
                  writable: !0,
                  enumerable: !1,
                  configurable: !0,
                }),
              fe
            );
          }
          if (Ce) throw (ae && !Ce.request && (Ce.request = ae), Ce);
          if (ze) throw ze;
          if (D instanceof h) throw (ae && !D.request && (D.request = ae), D);
          if (D && D.name === 'TypeError' && /Load failed|fetch/i.test(D.message)) {
            let fe = new h('Network Error', h.ERR_NETWORK, g, ae, D && D.response);
            throw (
              Object.defineProperty(fe, 'cause', {
                __proto__: null,
                value: D.cause || D,
                writable: !0,
                enumerable: !1,
                configurable: !0,
              }),
              fe
            );
          }
          throw h.from(D, D && D.code, g, ae, D && D.response);
        }
      };
    },
    Wx = new Map(),
    vp = new WeakSet(),
    Xx = (e) => {
      let t = Yx(e);
      return (t && vp.add(t), t);
    },
    Kx = (e) => vp.has(e),
    gp = (e) => {
      let t = Object.create(null),
        a = e && u.hasOwnProp(e, 'env') && e.env;
      ['fetch', 'Request', 'Response', 'Blob'].forEach((x) => {
        a && u.hasOwnProp(a, x) && (t[x] = a[x]);
      });
      let { fetch: n, Request: s, Response: o, Blob: r } = t,
        i = [s, o, n, r],
        c = i.length,
        p = c,
        l,
        m,
        f = Wx;
      for (; p--;)
        ((l = i[p]),
          (m = f.get(l)),
          m === void 0 && f.set(l, (m = p ? new Map() : Xx(t))),
          (f = m));
      return m;
    };
  gp();
  var aa = { http: Px, xhr: Lx, fetch: { get: gp } };
  u.forEach(aa, (e, t) => {
    if (e) {
      try {
        Object.defineProperty(e, 'name', { __proto__: null, value: t });
      } catch {}
      Object.defineProperty(e, 'adapterName', { __proto__: null, value: t });
    }
  });
  var Oc = (e) => `- ${e}`,
    Qx = (e) => u.isFunction(e) || e === null || e === !1;
  function Jx(e, t) {
    e = u.isArray(e) ? e : [e];
    let { length: a } = e,
      n,
      s,
      o = {};
    for (let r = 0; r < a; r++) {
      n = e[r];
      let i;
      if (((s = n), !Qx(n) && ((s = aa[(i = String(n)).toLowerCase()]), s === void 0)))
        throw new h(`Unknown adapter '${i}'`);
      if (s && (u.isFunction(s) || (s = s.get(t)))) break;
      o[i || '#' + r] = s;
    }
    if (!s) {
      let r = Object.entries(o).map(
          ([c, p]) =>
            `adapter ${c} ` +
            (p === !1 ? 'is not supported by the environment' : 'is not available in the build'),
        ),
        i = a
          ? r.length > 1
            ? `since :
` +
              r.map(Oc).join(`
`)
            : ' ' + Oc(r[0])
          : 'as no adapter specified';
      throw new h('There is no suitable adapter to dispatch the request ' + i, h.ERR_NOT_SUPPORT);
    }
    return s;
  }
  function Zx(e) {
    return !!e && (e === aa.xhr || e === aa.http || Kx(e));
  }
  var na = { getAdapter: Jx, isBuiltinAdapter: Zx, adapters: aa };
  function yp(e, t) {
    let a = u.getSafeProp(e, 'url');
    if (a != null || u.getSafeProp(e, 'baseURL')) return;
    let n = t(),
      s = na.adapters.http;
    if (!(s && n === s && u.getSafeProp(e, 'socketPath')) && na.isBuiltinAdapter(n))
      throw new h(
        `Invalid URL: url cannot be ${a === null ? 'null' : 'undefined'} when baseURL is not set`,
        h.ERR_INVALID_URL,
        e,
      );
  }
  function Yn(e) {
    if ((e.cancelToken && e.cancelToken.throwIfRequested(), e.signal && e.signal.aborted))
      throw new Me(null, e);
  }
  function eh() {
    return typeof performance < 'u' && u.isFunction(performance.now)
      ? () => performance.now()
      : Date.now;
  }
  function Ac(e, t) {
    return Math.max(0, Math.round(e() - t));
  }
  function Wn(e) {
    let t = u.toSafeFlatObject(e);
    if (
      (Yn(t),
      (t.headers = Q.from(u.getSafeProp(t, 'headers'))),
      (t.data = Mn.call(t, t.transformRequest)),
      ['post', 'put', 'patch'].indexOf(t.method) !== -1)
    ) {
      let o = t.data;
      t.headers.setContentType(
        u.isBlob(o) || u.isFile(o)
          ? o.type || 'application/octet-stream'
          : 'application/x-www-form-urlencoded',
        !1,
      );
    }
    let a = na.getAdapter(t.adapter || Rt.adapter, t);
    yp(t, () => a);
    let n = eh(),
      s = n();
    return a(t).then(
      function (r) {
        (Yn(t), (r.duration = Ac(n, s)), (t.response = r));
        try {
          r.data = Mn.call(t, t.transformResponse, r);
        } finally {
          delete t.response;
        }
        return ((r.headers = Q.from(r.headers)), r);
      },
      function (r) {
        if (!Xc(r) && (Yn(t), r && r.response)) {
          ((r.response.duration = Ac(n, s)), (t.response = r.response));
          try {
            r.response.data = Mn.call(t, t.transformResponse, r.response);
          } finally {
            delete t.response;
          }
          r.response.headers = Q.from(r.response.headers);
        }
        return Promise.reject(r);
      },
    );
  }
  var Ga = {};
  ['object', 'boolean', 'number', 'function', 'string', 'symbol'].forEach((e, t) => {
    Ga[e] = function (n) {
      return typeof n === e || 'a' + (t < 1 ? 'n ' : ' ') + e;
    };
  });
  var Pc = {};
  Ga.transitional = function (t, a, n) {
    function s(o, r) {
      return '[Axios v' + ea + "] Transitional option '" + o + "'" + r + (n ? '. ' + n : '');
    }
    return (o, r, i) => {
      if (t === !1)
        throw new h(s(r, ' has been removed' + (a ? ' in ' + a : '')), h.ERR_DEPRECATED);
      return (
        a &&
          !Pc[r] &&
          ((Pc[r] = !0),
          console.warn(
            s(r, ' has been deprecated since v' + a + ' and will be removed in the near future'),
          )),
        t ? t(o, r, i) : !0
      );
    };
  };
  Ga.spelling = function (t) {
    return (a, n) => (console.warn(`${n} is likely a misspelling of ${t}`), !0);
  };
  function th(e, t, a) {
    if (typeof e != 'object' || e === null)
      throw new h('options must be an object', h.ERR_BAD_OPTION_VALUE);
    let n = Object.keys(e),
      s = n.length;
    for (; s-- > 0;) {
      let o = n[s],
        r = Object.prototype.hasOwnProperty.call(t, o) ? t[o] : void 0;
      if (r) {
        let i = e[o],
          c = i === void 0 || r(i, o, e);
        if (c !== !0) throw new h('option ' + o + ' must be ' + c, h.ERR_BAD_OPTION_VALUE);
        continue;
      }
      if (a !== !0) throw new h('Unknown option ' + o, h.ERR_BAD_OPTION);
    }
  }
  var ja = { assertOptions: th, validators: Ga },
    pe = ja.validators,
    Xn = (e) => {
      if (e == null || u.isPlainObject(e) || e instanceof Q) return !0;
      try {
        return (
          u.isObject(e) &&
          u.getSafeProp(e, Symbol.toStringTag) === 'AxiosHeaders' &&
          [
            'toJSON',
            'set',
            'get',
            'has',
            'delete',
            'clear',
            'normalize',
            'concat',
            'toString',
            Symbol.iterator,
          ].every((t) => u.isFunction(u.getSafeProp(e, t)))
        );
      } catch {
        return !1;
      }
    },
    De = class {
      constructor(t) {
        ((this.defaults = t || {}),
          (this.interceptors = { request: new Ia(), response: new Ia() }));
      }
      async request(t, a) {
        try {
          return await this._request(t, a);
        } catch (n) {
          if (n instanceof Error)
            try {
              let s = {};
              Error.captureStackTrace ? Error.captureStackTrace(s) : (s = new Error());
              let o = s.stack,
                r = '';
              if (typeof o == 'string') {
                let i = o.indexOf(`
`);
                r = i === -1 ? '' : o.slice(i + 1);
              }
              if (!n.stack) n.stack = r;
              else if (r) {
                let i = r.indexOf(`
`),
                  c =
                    i === -1
                      ? -1
                      : r.indexOf(
                          `
`,
                          i + 1,
                        ),
                  p = c === -1 ? r : r.slice(c + 1),
                  l = String(n.stack),
                  m = Ym(n, l),
                  f = m === -1 ? l : l.slice(0, m),
                  x = m === -1 ? '' : l.slice(m);
                f.endsWith(p) ||
                  (n.stack =
                    f +
                    `
` +
                    r +
                    x);
              }
            } catch {}
          throw n;
        }
      }
      _request(t, a) {
        typeof t == 'string'
          ? (a = kx(this.defaults, u.isObject(a) || u.isFunction(a) ? a : {}, t))
          : (a = rt(this.defaults, t || {}));
        let { transitional: n, paramsSerializer: s, headers: o } = a;
        (n !== void 0 &&
          ja.assertOptions(
            n,
            {
              silentJSONParsing: pe.transitional(pe.boolean),
              forcedJSONParsing: pe.transitional(pe.boolean),
              clarifyTimeoutError: pe.transitional(pe.boolean),
              legacyInterceptorReqResOrdering: pe.transitional(pe.boolean),
              advertiseZstdAcceptEncoding: pe.transitional(pe.boolean),
              validateStatusUndefinedResolves: pe.transitional(pe.boolean),
              encodeBasicAuthUsername: pe.transitional(pe.boolean),
            },
            !1,
          ),
          s != null &&
            (u.isFunction(s)
              ? (a.paramsSerializer = { serialize: s })
              : ja.assertOptions(s, { encode: pe.function, serialize: pe.function }, !0)),
          a.allowAbsoluteUrls !== void 0 ||
            (u.hasOwnProp(this.defaults, 'allowAbsoluteUrls') &&
            this.defaults.allowAbsoluteUrls !== void 0
              ? (a.allowAbsoluteUrls = this.defaults.allowAbsoluteUrls)
              : (a.allowAbsoluteUrls = !0)),
          ja.assertOptions(
            a,
            {
              baseUrl: pe.spelling('baseURL'),
              withXsrfToken: pe.spelling('withXSRFToken'),
              serializeErrorResponse: pe.boolean,
            },
            !0,
          ),
          (a.method = (
            u.getSafeProp(a, 'method') ||
            u.getSafeProp(this.defaults, 'method') ||
            'get'
          ).toLowerCase()));
        let r = u.getSafeProp(o, 'common'),
          i = u.getSafeProp(o, a.method),
          c = o && u.merge(Xn(r) ? r : void 0, Xn(i) ? i : void 0);
        (o &&
          u.forEach(Wc.concat('common'), (w) => {
            Xn(u.getSafeProp(o, w)) && delete o[w];
          }),
          (a.headers = Q.concat(c, o)));
        let p = [],
          l = !0;
        this.interceptors.request.forEach(function (E) {
          if (typeof E.runWhen == 'function' && E.runWhen(a) === !1) return;
          l = l && E.synchronous;
          let P = a.transitional || Ha;
          P && P.legacyInterceptorReqResOrdering
            ? p.unshift(E.fulfilled, E.rejected)
            : p.push(E.fulfilled, E.rejected);
        });
        let m = [];
        this.interceptors.response.forEach(function (E) {
          m.push(E.fulfilled, E.rejected);
        });
        let f,
          x = 0,
          S;
        if (!l) {
          let w = [Wn.bind(this), void 0];
          for (w.unshift(...p), w.push(...m), S = w.length, f = Promise.resolve(a); x < S;)
            f = f.then(w[x++], w[x++]);
          return f;
        }
        S = p.length;
        let b = a;
        for (; x < S;) {
          let w = p[x++],
            E = p[x++];
          try {
            b = w ? w(b) : b;
          } catch (P) {
            if (!E) {
              f = Promise.reject(P);
              break;
            }
            try {
              let g = E.call(this, P);
              u.isThenable(g) && (f = Promise.resolve(g).then(() => Wn.call(this, b)));
            } catch (g) {
              f = Promise.reject(g);
            }
            break;
          }
        }
        if (!f)
          try {
            f = Wn.call(this, b);
          } catch (w) {
            f = Promise.reject(w);
          }
        for (x = 0, S = m.length; x < S;) f = f.then(m[x++], m[x++]);
        return f;
      }
      getUri(t) {
        ((t = rt(this.defaults, t)), yp(t, () => na.getAdapter(t.adapter || Rt.adapter, t)));
        let a = bs(t.baseURL, t.url, t.allowAbsoluteUrls, t);
        return xs(a, t.params, t.paramsSerializer);
      }
    };
  u.forEach(['delete', 'get', 'head', 'options'], function (t) {
    De.prototype[t] = async function (a, n) {
      return this.request(
        rt(n || {}, { method: t, url: a, data: n && u.hasOwnProp(n, 'data') ? n.data : void 0 }),
      );
    };
  });
  u.forEach(['post', 'put', 'patch', 'query'], function (t) {
    function a(n) {
      return async function (o, r, i) {
        return this.request(
          rt(i || {}, {
            method: t,
            headers: n ? { 'Content-Type': 'multipart/form-data' } : {},
            url: o,
            data: r,
          }),
        );
      };
    }
    ((De.prototype[t] = a()), t !== 'query' && (De.prototype[t + 'Form'] = a(!0)));
  });
  var is = class e {
    constructor(t) {
      if (typeof t != 'function') throw new TypeError('executor must be a function.');
      let a;
      this.promise = new Promise(function (o) {
        a = o;
      });
      let n = this;
      (this.promise.then((s) => {
        if (!n._listeners) return;
        let o = n._listeners.length;
        for (; o-- > 0;) n._listeners[o](s);
        n._listeners = null;
      }),
        (this.promise.then = (s) => {
          let o,
            r = new Promise((i) => {
              (n.subscribe(i), (o = i));
            }).then(s);
          return (
            (r.cancel = function () {
              n.unsubscribe(o);
            }),
            r
          );
        }),
        t(function (o, r, i) {
          n.reason || ((n.reason = new Me(o, r, i)), a(n.reason));
        }));
    }
    throwIfRequested() {
      if (this.reason) throw this.reason;
    }
    subscribe(t) {
      if (this.reason) {
        t(this.reason);
        return;
      }
      this._listeners ? this._listeners.push(t) : (this._listeners = [t]);
    }
    unsubscribe(t) {
      if (!this._listeners) return;
      let a = this._listeners.indexOf(t);
      a !== -1 && this._listeners.splice(a, 1);
    }
    toAbortSignal() {
      let t = new AbortController(),
        a = (n) => {
          t.abort(n);
        };
      return (this.subscribe(a), (t.signal.unsubscribe = () => this.unsubscribe(a)), t.signal);
    }
    static source() {
      let t;
      return {
        token: new e(function (s) {
          t = s;
        }),
        cancel: t,
      };
    }
  };
  function ah(e) {
    return function (a) {
      return e.apply(null, a);
    };
  }
  function nh(e) {
    return u.isObject(e) && e.isAxiosError === !0;
  }
  var Ua = {
    Continue: 100,
    SwitchingProtocols: 101,
    Processing: 102,
    EarlyHints: 103,
    Ok: 200,
    Created: 201,
    Accepted: 202,
    NonAuthoritativeInformation: 203,
    NoContent: 204,
    ResetContent: 205,
    PartialContent: 206,
    MultiStatus: 207,
    AlreadyReported: 208,
    ImUsed: 226,
    MultipleChoices: 300,
    MovedPermanently: 301,
    Found: 302,
    SeeOther: 303,
    NotModified: 304,
    UseProxy: 305,
    Unused: 306,
    TemporaryRedirect: 307,
    PermanentRedirect: 308,
    BadRequest: 400,
    Unauthorized: 401,
    PaymentRequired: 402,
    Forbidden: 403,
    NotFound: 404,
    MethodNotAllowed: 405,
    NotAcceptable: 406,
    ProxyAuthenticationRequired: 407,
    RequestTimeout: 408,
    Conflict: 409,
    Gone: 410,
    LengthRequired: 411,
    PreconditionFailed: 412,
    PayloadTooLarge: 413,
    ContentTooLarge: 413,
    UriTooLong: 414,
    UnsupportedMediaType: 415,
    RangeNotSatisfiable: 416,
    ExpectationFailed: 417,
    ImATeapot: 418,
    MisdirectedRequest: 421,
    UnprocessableEntity: 422,
    UnprocessableContent: 422,
    Locked: 423,
    FailedDependency: 424,
    TooEarly: 425,
    UpgradeRequired: 426,
    PreconditionRequired: 428,
    TooManyRequests: 429,
    RequestHeaderFieldsTooLarge: 431,
    UnavailableForLegalReasons: 451,
    InternalServerError: 500,
    NotImplemented: 501,
    BadGateway: 502,
    ServiceUnavailable: 503,
    GatewayTimeout: 504,
    HttpVersionNotSupported: 505,
    VariantAlsoNegotiates: 506,
    InsufficientStorage: 507,
    LoopDetected: 508,
    NotExtended: 510,
    NetworkAuthenticationRequired: 511,
    WebServerReturnsAnUnknownError: 520,
    WebServerIsDown: 521,
    ConnectionTimedOut: 522,
    OriginIsUnreachable: 523,
    TimeoutOccurred: 524,
    SslHandshakeFailed: 525,
    InvalidSslCertificate: 526,
  };
  Object.entries(Ua).forEach(([e, t]) => {
    Ua[t] === void 0 && (Ua[t] = e);
  });
  function Sp(e) {
    let t = new De(e),
      a = ls(De.prototype.request, t);
    return (
      u.extend(a, De.prototype, t, { allOwnKeys: !0 }),
      u.extend(a, t, null, { allOwnKeys: !0 }),
      (a.create = function (s) {
        return Sp(rt(e, s));
      }),
      a
    );
  }
  var re = Sp(Rt);
  re.Axios = De;
  re.CanceledError = Me;
  re.CancelToken = is;
  re.isCancel = Xc;
  re.VERSION = ea;
  re.toFormData = za;
  re.AxiosError = h;
  re.Cancel = re.CanceledError;
  re.all = function (t) {
    return Promise.all(t);
  };
  re.spread = ah;
  re.isAxiosError = nh;
  re.mergeConfig = rt;
  re.AxiosHeaders = Q;
  re.formToJSON = (e) => Yc(u.isHTMLForm(e) ? new FormData(e) : e);
  re.getAdapter = na.getAdapter;
  re.HttpStatusCode = Ua;
  re.default = re;
  wp.exports = re;
});
var ws = _((_e) => {
  'use strict';
  Object.defineProperty(_e, '__esModule', { value: !0 });
  _e.operationServerMap =
    _e.RequiredError =
    _e.BaseAPI =
    _e.COLLECTION_FORMATS =
    _e.BASE_PATH =
      void 0;
  var sh = gs();
  _e.BASE_PATH = 'http://localhost:3000'.replace(/\/+$/, '');
  _e.COLLECTION_FORMATS = { csv: ',', ssv: ' ', tsv: '	', pipes: '|' };
  var ys = class {
    basePath;
    axios;
    configuration;
    constructor(t, a = _e.BASE_PATH, n = sh.default) {
      ((this.basePath = a),
        (this.axios = n),
        t && ((this.configuration = t), (this.basePath = t.basePath ?? a)));
    }
  };
  _e.BaseAPI = ys;
  var Ss = class extends Error {
    field;
    constructor(t, a) {
      (super(a), (this.field = t), (this.name = 'RequiredError'));
    }
  };
  _e.RequiredError = Ss;
  _e.operationServerMap = {};
});
var Op = _((K) => {
  'use strict';
  Object.defineProperty(K, '__esModule', { value: !0 });
  K.createRequestFunction =
    K.toPathString =
    K.serializeDataIfNeeded =
    K.replaceWithSerializableTypeIfNeeded =
    K.setSearchParams =
    K.setOAuthToObject =
    K.setBearerAuthToObject =
    K.setBasicAuthToObject =
    K.setApiKeyToObject =
    K.assertParamExists =
    K.DUMMY_BASE_URL =
      void 0;
  var oh = ws();
  K.DUMMY_BASE_URL = 'https://example.com';
  var rh = function (e, t, a) {
    if (a == null)
      throw new oh.RequiredError(
        t,
        `Required parameter ${t} was null or undefined when calling ${e}.`,
      );
  };
  K.assertParamExists = rh;
  var ih = async function (e, t, a) {
    if (a && a.apiKey) {
      let n = typeof a.apiKey == 'function' ? await a.apiKey(t) : await a.apiKey;
      e[t] = n;
    }
  };
  K.setApiKeyToObject = ih;
  var ch = function (e, t) {
    t && (t.username || t.password) && (e.auth = { username: t.username, password: t.password });
  };
  K.setBasicAuthToObject = ch;
  var ph = async function (e, t) {
    if (t && t.accessToken) {
      let a = typeof t.accessToken == 'function' ? await t.accessToken() : await t.accessToken;
      e.Authorization = 'Bearer ' + a;
    }
  };
  K.setBearerAuthToObject = ph;
  var lh = async function (e, t, a, n) {
    if (n && n.accessToken) {
      let s = typeof n.accessToken == 'function' ? await n.accessToken(t, a) : await n.accessToken;
      e.Authorization = 'Bearer ' + s;
    }
  };
  K.setOAuthToObject = lh;
  function Os(e, t, a = '') {
    t != null &&
      (typeof t == 'object'
        ? Array.isArray(t) || t instanceof Set
          ? t.forEach((n) => Os(e, n, a))
          : Object.keys(t).forEach((n) => Os(e, t[n], `${a}${a !== '' ? '.' : ''}${n}`))
        : e.has(a)
          ? e.append(a, t)
          : e.set(a, t));
  }
  var uh = function (e, ...t) {
    let a = new URLSearchParams(e.search);
    (Os(a, t), (e.search = a.toString()));
  };
  K.setSearchParams = uh;
  var dh = function (e, t) {
    return t instanceof Set ? Array.from(t) : t;
  };
  K.replaceWithSerializableTypeIfNeeded = dh;
  var mh = function (e, t, a) {
    let n = typeof e != 'string';
    return (n && a && a.isJsonMime ? a.isJsonMime(t.headers['Content-Type']) : n)
      ? JSON.stringify(e !== void 0 ? e : {}, K.replaceWithSerializableTypeIfNeeded)
      : e || '';
  };
  K.serializeDataIfNeeded = mh;
  var fh = function (e) {
    return e.pathname + e.search + e.hash;
  };
  K.toPathString = fh;
  var xh = function (e, t, a, n) {
    return (s = t, o = a) => {
      let r = { ...e.options, url: (s.defaults.baseURL ? '' : (n?.basePath ?? o)) + e.url };
      return s.request(r);
    };
  };
  K.createRequestFunction = xh;
});
var Ap = _((R) => {
  'use strict';
  Object.defineProperty(R, '__esModule', { value: !0 });
  R.SandboxApi = R.SandboxApiFactory = R.SandboxApiFp = R.SandboxApiAxiosParamCreator = void 0;
  var I = gs(),
    d = Op(),
    y = ws(),
    hh = function (e) {
      return {
        addSandboxNodes: async (t, a, n, s = {}) => {
          ((0, d.assertParamExists)('addSandboxNodes', 'sandboxIdOrName', t),
            (0, d.assertParamExists)('addSandboxNodes', 'addGangNodes', a));
          let o = '/sandbox/{sandboxIdOrName}/nodes'.replace(
              '{sandboxIdOrName}',
              encodeURIComponent(String(t)),
            ),
            r = new URL(o, d.DUMMY_BASE_URL),
            i;
          e && (i = e.baseOptions);
          let c = { method: 'POST', ...i, ...s },
            p = {},
            l = {};
          (await (0, d.setBearerAuthToObject)(p, e),
            (p['Content-Type'] = 'application/json'),
            (p.Accept = 'application/json'),
            n != null && (p['X-Daytona-Organization-ID'] = String(n)),
            (0, d.setSearchParams)(r, l));
          let m = i && i.headers ? i.headers : {};
          return (
            (c.headers = { ...p, ...m, ...s.headers }),
            (c.data = (0, d.serializeDataIfNeeded)(a, c, e)),
            { url: (0, d.toPathString)(r), options: c }
          );
        },
        archiveSandbox: async (t, a, n = {}) => {
          (0, d.assertParamExists)('archiveSandbox', 'sandboxIdOrName', t);
          let s = '/sandbox/{sandboxIdOrName}/archive'.replace(
              '{sandboxIdOrName}',
              encodeURIComponent(String(t)),
            ),
            o = new URL(s, d.DUMMY_BASE_URL),
            r;
          e && (r = e.baseOptions);
          let i = { method: 'POST', ...r, ...n },
            c = {},
            p = {};
          (await (0, d.setBearerAuthToObject)(c, e),
            (c.Accept = 'application/json'),
            a != null && (c['X-Daytona-Organization-ID'] = String(a)),
            (0, d.setSearchParams)(o, p));
          let l = r && r.headers ? r.headers : {};
          return (
            (i.headers = { ...c, ...l, ...n.headers }),
            { url: (0, d.toPathString)(o), options: i }
          );
        },
        createBackup: async (t, a, n = {}) => {
          (0, d.assertParamExists)('createBackup', 'sandboxIdOrName', t);
          let s = '/sandbox/{sandboxIdOrName}/backup'.replace(
              '{sandboxIdOrName}',
              encodeURIComponent(String(t)),
            ),
            o = new URL(s, d.DUMMY_BASE_URL),
            r;
          e && (r = e.baseOptions);
          let i = { method: 'POST', ...r, ...n },
            c = {},
            p = {};
          (await (0, d.setBearerAuthToObject)(c, e),
            (c.Accept = 'application/json'),
            a != null && (c['X-Daytona-Organization-ID'] = String(a)),
            (0, d.setSearchParams)(o, p));
          let l = r && r.headers ? r.headers : {};
          return (
            (i.headers = { ...c, ...l, ...n.headers }),
            { url: (0, d.toPathString)(o), options: i }
          );
        },
        createSandbox: async (t, a, n = {}) => {
          (0, d.assertParamExists)('createSandbox', 'createSandbox', t);
          let s = '/sandbox',
            o = new URL(s, d.DUMMY_BASE_URL),
            r;
          e && (r = e.baseOptions);
          let i = { method: 'POST', ...r, ...n },
            c = {},
            p = {};
          (await (0, d.setBearerAuthToObject)(c, e),
            (c['Content-Type'] = 'application/json'),
            (c.Accept = 'application/json'),
            a != null && (c['X-Daytona-Organization-ID'] = String(a)),
            (0, d.setSearchParams)(o, p));
          let l = r && r.headers ? r.headers : {};
          return (
            (i.headers = { ...c, ...l, ...n.headers }),
            (i.data = (0, d.serializeDataIfNeeded)(t, i, e)),
            { url: (0, d.toPathString)(o), options: i }
          );
        },
        createSandboxSnapshot: async (t, a, n, s = {}) => {
          ((0, d.assertParamExists)('createSandboxSnapshot', 'sandboxIdOrName', t),
            (0, d.assertParamExists)('createSandboxSnapshot', 'createSandboxSnapshot', a));
          let o = '/sandbox/{sandboxIdOrName}/snapshot'.replace(
              '{sandboxIdOrName}',
              encodeURIComponent(String(t)),
            ),
            r = new URL(o, d.DUMMY_BASE_URL),
            i;
          e && (i = e.baseOptions);
          let c = { method: 'POST', ...i, ...s },
            p = {},
            l = {};
          (await (0, d.setBearerAuthToObject)(p, e),
            (p['Content-Type'] = 'application/json'),
            (p.Accept = 'application/json'),
            n != null && (p['X-Daytona-Organization-ID'] = String(n)),
            (0, d.setSearchParams)(r, l));
          let m = i && i.headers ? i.headers : {};
          return (
            (c.headers = { ...p, ...m, ...s.headers }),
            (c.data = (0, d.serializeDataIfNeeded)(a, c, e)),
            { url: (0, d.toPathString)(r), options: c }
          );
        },
        createSshAccess: async (t, a, n, s = {}) => {
          (0, d.assertParamExists)('createSshAccess', 'sandboxIdOrName', t);
          let o = '/sandbox/{sandboxIdOrName}/ssh-access'.replace(
              '{sandboxIdOrName}',
              encodeURIComponent(String(t)),
            ),
            r = new URL(o, d.DUMMY_BASE_URL),
            i;
          e && (i = e.baseOptions);
          let c = { method: 'POST', ...i, ...s },
            p = {},
            l = {};
          (await (0, d.setBearerAuthToObject)(p, e),
            n !== void 0 && (l.expiresInMinutes = n),
            (p.Accept = 'application/json'),
            a != null && (p['X-Daytona-Organization-ID'] = String(a)),
            (0, d.setSearchParams)(r, l));
          let m = i && i.headers ? i.headers : {};
          return (
            (c.headers = { ...p, ...m, ...s.headers }),
            { url: (0, d.toPathString)(r), options: c }
          );
        },
        deleteSandbox: async (t, a, n = {}) => {
          (0, d.assertParamExists)('deleteSandbox', 'sandboxIdOrName', t);
          let s = '/sandbox/{sandboxIdOrName}'.replace(
              '{sandboxIdOrName}',
              encodeURIComponent(String(t)),
            ),
            o = new URL(s, d.DUMMY_BASE_URL),
            r;
          e && (r = e.baseOptions);
          let i = { method: 'DELETE', ...r, ...n },
            c = {},
            p = {};
          (await (0, d.setBearerAuthToObject)(c, e),
            (c.Accept = 'application/json'),
            a != null && (c['X-Daytona-Organization-ID'] = String(a)),
            (0, d.setSearchParams)(o, p));
          let l = r && r.headers ? r.headers : {};
          return (
            (i.headers = { ...c, ...l, ...n.headers }),
            { url: (0, d.toPathString)(o), options: i }
          );
        },
        expireSignedPortPreviewUrl: async (t, a, n, s, o = {}) => {
          ((0, d.assertParamExists)('expireSignedPortPreviewUrl', 'sandboxIdOrName', t),
            (0, d.assertParamExists)('expireSignedPortPreviewUrl', 'port', a),
            (0, d.assertParamExists)('expireSignedPortPreviewUrl', 'token', n));
          let r = '/sandbox/{sandboxIdOrName}/ports/{port}/signed-preview-url/{token}/expire'
              .replace('{sandboxIdOrName}', encodeURIComponent(String(t)))
              .replace('{port}', encodeURIComponent(String(a)))
              .replace('{token}', encodeURIComponent(String(n))),
            i = new URL(r, d.DUMMY_BASE_URL),
            c;
          e && (c = e.baseOptions);
          let p = { method: 'POST', ...c, ...o },
            l = {},
            m = {};
          (await (0, d.setBearerAuthToObject)(l, e),
            s != null && (l['X-Daytona-Organization-ID'] = String(s)),
            (0, d.setSearchParams)(i, m));
          let f = c && c.headers ? c.headers : {};
          return (
            (p.headers = { ...l, ...f, ...o.headers }),
            { url: (0, d.toPathString)(i), options: p }
          );
        },
        forkSandbox: async (t, a, n, s = {}) => {
          ((0, d.assertParamExists)('forkSandbox', 'sandboxIdOrName', t),
            (0, d.assertParamExists)('forkSandbox', 'forkSandbox', a));
          let o = '/sandbox/{sandboxIdOrName}/fork'.replace(
              '{sandboxIdOrName}',
              encodeURIComponent(String(t)),
            ),
            r = new URL(o, d.DUMMY_BASE_URL),
            i;
          e && (i = e.baseOptions);
          let c = { method: 'POST', ...i, ...s },
            p = {},
            l = {};
          (await (0, d.setBearerAuthToObject)(p, e),
            (p['Content-Type'] = 'application/json'),
            (p.Accept = 'application/json'),
            n != null && (p['X-Daytona-Organization-ID'] = String(n)),
            (0, d.setSearchParams)(r, l));
          let m = i && i.headers ? i.headers : {};
          return (
            (c.headers = { ...p, ...m, ...s.headers }),
            (c.data = (0, d.serializeDataIfNeeded)(a, c, e)),
            { url: (0, d.toPathString)(r), options: c }
          );
        },
        getBuildLogs: async (t, a, n, s = {}) => {
          (0, d.assertParamExists)('getBuildLogs', 'sandboxIdOrName', t);
          let o = '/sandbox/{sandboxIdOrName}/build-logs'.replace(
              '{sandboxIdOrName}',
              encodeURIComponent(String(t)),
            ),
            r = new URL(o, d.DUMMY_BASE_URL),
            i;
          e && (i = e.baseOptions);
          let c = { method: 'GET', ...i, ...s },
            p = {},
            l = {};
          (await (0, d.setBearerAuthToObject)(p, e),
            n !== void 0 && (l.follow = n),
            a != null && (p['X-Daytona-Organization-ID'] = String(a)),
            (0, d.setSearchParams)(r, l));
          let m = i && i.headers ? i.headers : {};
          return (
            (c.headers = { ...p, ...m, ...s.headers }),
            { url: (0, d.toPathString)(r), options: c }
          );
        },
        getBuildLogsUrl: async (t, a, n = {}) => {
          (0, d.assertParamExists)('getBuildLogsUrl', 'sandboxIdOrName', t);
          let s = '/sandbox/{sandboxIdOrName}/build-logs-url'.replace(
              '{sandboxIdOrName}',
              encodeURIComponent(String(t)),
            ),
            o = new URL(s, d.DUMMY_BASE_URL),
            r;
          e && (r = e.baseOptions);
          let i = { method: 'GET', ...r, ...n },
            c = {},
            p = {};
          (await (0, d.setBearerAuthToObject)(c, e),
            (c.Accept = 'application/json'),
            a != null && (c['X-Daytona-Organization-ID'] = String(a)),
            (0, d.setSearchParams)(o, p));
          let l = r && r.headers ? r.headers : {};
          return (
            (i.headers = { ...c, ...l, ...n.headers }),
            { url: (0, d.toPathString)(o), options: i }
          );
        },
        getGangMembershipOperation: async (t, a, n, s = {}) => {
          ((0, d.assertParamExists)('getGangMembershipOperation', 'sandboxIdOrName', t),
            (0, d.assertParamExists)('getGangMembershipOperation', 'operationId', a));
          let o = '/sandbox/{sandboxIdOrName}/membership-operations/{operationId}'
              .replace('{sandboxIdOrName}', encodeURIComponent(String(t)))
              .replace('{operationId}', encodeURIComponent(String(a))),
            r = new URL(o, d.DUMMY_BASE_URL),
            i;
          e && (i = e.baseOptions);
          let c = { method: 'GET', ...i, ...s },
            p = {},
            l = {};
          (await (0, d.setBearerAuthToObject)(p, e),
            (p.Accept = 'application/json'),
            n != null && (p['X-Daytona-Organization-ID'] = String(n)),
            (0, d.setSearchParams)(r, l));
          let m = i && i.headers ? i.headers : {};
          return (
            (c.headers = { ...p, ...m, ...s.headers }),
            { url: (0, d.toPathString)(r), options: c }
          );
        },
        getOrganizationBySandboxId: async (t, a, n = {}) => {
          (0, d.assertParamExists)('getOrganizationBySandboxId', 'sandboxId', t);
          let s = '/sandbox/{sandboxId}/organization'.replace(
              '{sandboxId}',
              encodeURIComponent(String(t)),
            ),
            o = new URL(s, d.DUMMY_BASE_URL),
            r;
          e && (r = e.baseOptions);
          let i = { method: 'GET', ...r, ...n },
            c = {},
            p = {};
          (await (0, d.setBearerAuthToObject)(c, e),
            (c.Accept = 'application/json'),
            a != null && (c['X-Daytona-Organization-ID'] = String(a)),
            (0, d.setSearchParams)(o, p));
          let l = r && r.headers ? r.headers : {};
          return (
            (i.headers = { ...c, ...l, ...n.headers }),
            { url: (0, d.toPathString)(o), options: i }
          );
        },
        getPortPreviewUrl: async (t, a, n, s = {}) => {
          ((0, d.assertParamExists)('getPortPreviewUrl', 'sandboxIdOrName', t),
            (0, d.assertParamExists)('getPortPreviewUrl', 'port', a));
          let o = '/sandbox/{sandboxIdOrName}/ports/{port}/preview-url'
              .replace('{sandboxIdOrName}', encodeURIComponent(String(t)))
              .replace('{port}', encodeURIComponent(String(a))),
            r = new URL(o, d.DUMMY_BASE_URL),
            i;
          e && (i = e.baseOptions);
          let c = { method: 'GET', ...i, ...s },
            p = {},
            l = {};
          (await (0, d.setBearerAuthToObject)(p, e),
            (p.Accept = 'application/json'),
            n != null && (p['X-Daytona-Organization-ID'] = String(n)),
            (0, d.setSearchParams)(r, l));
          let m = i && i.headers ? i.headers : {};
          return (
            (c.headers = { ...p, ...m, ...s.headers }),
            { url: (0, d.toPathString)(r), options: c }
          );
        },
        getRegionQuotaBySandboxId: async (t, a, n = {}) => {
          (0, d.assertParamExists)('getRegionQuotaBySandboxId', 'sandboxId', t);
          let s = '/sandbox/{sandboxId}/region-quota'.replace(
              '{sandboxId}',
              encodeURIComponent(String(t)),
            ),
            o = new URL(s, d.DUMMY_BASE_URL),
            r;
          e && (r = e.baseOptions);
          let i = { method: 'GET', ...r, ...n },
            c = {},
            p = {};
          (await (0, d.setBearerAuthToObject)(c, e),
            (c.Accept = 'application/json'),
            a != null && (c['X-Daytona-Organization-ID'] = String(a)),
            (0, d.setSearchParams)(o, p));
          let l = r && r.headers ? r.headers : {};
          return (
            (i.headers = { ...c, ...l, ...n.headers }),
            { url: (0, d.toPathString)(o), options: i }
          );
        },
        getSandbox: async (t, a, n, s = {}) => {
          (0, d.assertParamExists)('getSandbox', 'sandboxIdOrName', t);
          let o = '/sandbox/{sandboxIdOrName}'.replace(
              '{sandboxIdOrName}',
              encodeURIComponent(String(t)),
            ),
            r = new URL(o, d.DUMMY_BASE_URL),
            i;
          e && (i = e.baseOptions);
          let c = { method: 'GET', ...i, ...s },
            p = {},
            l = {};
          (await (0, d.setBearerAuthToObject)(p, e),
            n !== void 0 && (l.verbose = n),
            (p.Accept = 'application/json'),
            a != null && (p['X-Daytona-Organization-ID'] = String(a)),
            (0, d.setSearchParams)(r, l));
          let m = i && i.headers ? i.headers : {};
          return (
            (c.headers = { ...p, ...m, ...s.headers }),
            { url: (0, d.toPathString)(r), options: c }
          );
        },
        getSandboxAncestors: async (t, a, n = {}) => {
          (0, d.assertParamExists)('getSandboxAncestors', 'sandboxIdOrName', t);
          let s = '/sandbox/{sandboxIdOrName}/ancestors'.replace(
              '{sandboxIdOrName}',
              encodeURIComponent(String(t)),
            ),
            o = new URL(s, d.DUMMY_BASE_URL),
            r;
          e && (r = e.baseOptions);
          let i = { method: 'GET', ...r, ...n },
            c = {},
            p = {};
          (await (0, d.setBearerAuthToObject)(c, e),
            (c.Accept = 'application/json'),
            a != null && (c['X-Daytona-Organization-ID'] = String(a)),
            (0, d.setSearchParams)(o, p));
          let l = r && r.headers ? r.headers : {};
          return (
            (i.headers = { ...c, ...l, ...n.headers }),
            { url: (0, d.toPathString)(o), options: i }
          );
        },
        getSandboxForks: async (t, a, n, s = {}) => {
          (0, d.assertParamExists)('getSandboxForks', 'sandboxIdOrName', t);
          let o = '/sandbox/{sandboxIdOrName}/forks'.replace(
              '{sandboxIdOrName}',
              encodeURIComponent(String(t)),
            ),
            r = new URL(o, d.DUMMY_BASE_URL),
            i;
          e && (i = e.baseOptions);
          let c = { method: 'GET', ...i, ...s },
            p = {},
            l = {};
          (await (0, d.setBearerAuthToObject)(p, e),
            n !== void 0 && (l.includeDestroyed = n),
            (p.Accept = 'application/json'),
            a != null && (p['X-Daytona-Organization-ID'] = String(a)),
            (0, d.setSearchParams)(r, l));
          let m = i && i.headers ? i.headers : {};
          return (
            (c.headers = { ...p, ...m, ...s.headers }),
            { url: (0, d.toPathString)(r), options: c }
          );
        },
        getSandboxLogs: async (t, a, n, s, o, r, i, c, p = {}) => {
          ((0, d.assertParamExists)('getSandboxLogs', 'sandboxId', t),
            (0, d.assertParamExists)('getSandboxLogs', 'from', a),
            (0, d.assertParamExists)('getSandboxLogs', 'to', n));
          let l = '/sandbox/{sandboxId}/telemetry/logs'.replace(
              '{sandboxId}',
              encodeURIComponent(String(t)),
            ),
            m = new URL(l, d.DUMMY_BASE_URL),
            f;
          e && (f = e.baseOptions);
          let x = { method: 'GET', ...f, ...p },
            S = {},
            b = {};
          (await (0, d.setBearerAuthToObject)(S, e),
            a !== void 0 && (b.from = a instanceof Date ? a.toISOString() : a),
            n !== void 0 && (b.to = n instanceof Date ? n.toISOString() : n),
            o !== void 0 && (b.page = o),
            r !== void 0 && (b.limit = r),
            i && (b.severities = i),
            c !== void 0 && (b.search = c),
            (S.Accept = 'application/json'),
            s != null && (S['X-Daytona-Organization-ID'] = String(s)),
            (0, d.setSearchParams)(m, b));
          let w = f && f.headers ? f.headers : {};
          return (
            (x.headers = { ...S, ...w, ...p.headers }),
            { url: (0, d.toPathString)(m), options: x }
          );
        },
        getSandboxMetrics: async (t, a, n, s, o, r = {}) => {
          ((0, d.assertParamExists)('getSandboxMetrics', 'sandboxId', t),
            (0, d.assertParamExists)('getSandboxMetrics', 'from', a),
            (0, d.assertParamExists)('getSandboxMetrics', 'to', n));
          let i = '/sandbox/{sandboxId}/telemetry/metrics'.replace(
              '{sandboxId}',
              encodeURIComponent(String(t)),
            ),
            c = new URL(i, d.DUMMY_BASE_URL),
            p;
          e && (p = e.baseOptions);
          let l = { method: 'GET', ...p, ...r },
            m = {},
            f = {};
          (await (0, d.setBearerAuthToObject)(m, e),
            a !== void 0 && (f.from = a instanceof Date ? a.toISOString() : a),
            n !== void 0 && (f.to = n instanceof Date ? n.toISOString() : n),
            o && (f.metricNames = o),
            (m.Accept = 'application/json'),
            s != null && (m['X-Daytona-Organization-ID'] = String(s)),
            (0, d.setSearchParams)(c, f));
          let x = p && p.headers ? p.headers : {};
          return (
            (l.headers = { ...m, ...x, ...r.headers }),
            { url: (0, d.toPathString)(c), options: l }
          );
        },
        getSandboxParent: async (t, a, n = {}) => {
          (0, d.assertParamExists)('getSandboxParent', 'sandboxIdOrName', t);
          let s = '/sandbox/{sandboxIdOrName}/parent'.replace(
              '{sandboxIdOrName}',
              encodeURIComponent(String(t)),
            ),
            o = new URL(s, d.DUMMY_BASE_URL),
            r;
          e && (r = e.baseOptions);
          let i = { method: 'GET', ...r, ...n },
            c = {},
            p = {};
          (await (0, d.setBearerAuthToObject)(c, e),
            (c.Accept = 'application/json'),
            a != null && (c['X-Daytona-Organization-ID'] = String(a)),
            (0, d.setSearchParams)(o, p));
          let l = r && r.headers ? r.headers : {};
          return (
            (i.headers = { ...c, ...l, ...n.headers }),
            { url: (0, d.toPathString)(o), options: i }
          );
        },
        getSandboxSigningKey: async (t, a, n = {}) => {
          (0, d.assertParamExists)('getSandboxSigningKey', 'sandboxId', t);
          let s = '/sandbox/{sandboxId}/signing-key'.replace(
              '{sandboxId}',
              encodeURIComponent(String(t)),
            ),
            o = new URL(s, d.DUMMY_BASE_URL),
            r;
          e && (r = e.baseOptions);
          let i = { method: 'GET', ...r, ...n },
            c = {},
            p = {};
          (await (0, d.setBearerAuthToObject)(c, e),
            (c.Accept = 'application/json'),
            a != null && (c['X-Daytona-Organization-ID'] = String(a)),
            (0, d.setSearchParams)(o, p));
          let l = r && r.headers ? r.headers : {};
          return (
            (i.headers = { ...c, ...l, ...n.headers }),
            { url: (0, d.toPathString)(o), options: i }
          );
        },
        getSandboxTraceSpans: async (t, a, n, s = {}) => {
          ((0, d.assertParamExists)('getSandboxTraceSpans', 'sandboxId', t),
            (0, d.assertParamExists)('getSandboxTraceSpans', 'traceId', a));
          let o = '/sandbox/{sandboxId}/telemetry/traces/{traceId}'
              .replace('{sandboxId}', encodeURIComponent(String(t)))
              .replace('{traceId}', encodeURIComponent(String(a))),
            r = new URL(o, d.DUMMY_BASE_URL),
            i;
          e && (i = e.baseOptions);
          let c = { method: 'GET', ...i, ...s },
            p = {},
            l = {};
          (await (0, d.setBearerAuthToObject)(p, e),
            (p.Accept = 'application/json'),
            n != null && (p['X-Daytona-Organization-ID'] = String(n)),
            (0, d.setSearchParams)(r, l));
          let m = i && i.headers ? i.headers : {};
          return (
            (c.headers = { ...p, ...m, ...s.headers }),
            { url: (0, d.toPathString)(r), options: c }
          );
        },
        getSandboxTraces: async (t, a, n, s, o, r, i = {}) => {
          ((0, d.assertParamExists)('getSandboxTraces', 'sandboxId', t),
            (0, d.assertParamExists)('getSandboxTraces', 'from', a),
            (0, d.assertParamExists)('getSandboxTraces', 'to', n));
          let c = '/sandbox/{sandboxId}/telemetry/traces'.replace(
              '{sandboxId}',
              encodeURIComponent(String(t)),
            ),
            p = new URL(c, d.DUMMY_BASE_URL),
            l;
          e && (l = e.baseOptions);
          let m = { method: 'GET', ...l, ...i },
            f = {},
            x = {};
          (await (0, d.setBearerAuthToObject)(f, e),
            a !== void 0 && (x.from = a instanceof Date ? a.toISOString() : a),
            n !== void 0 && (x.to = n instanceof Date ? n.toISOString() : n),
            o !== void 0 && (x.page = o),
            r !== void 0 && (x.limit = r),
            (f.Accept = 'application/json'),
            s != null && (f['X-Daytona-Organization-ID'] = String(s)),
            (0, d.setSearchParams)(p, x));
          let S = l && l.headers ? l.headers : {};
          return (
            (m.headers = { ...f, ...S, ...i.headers }),
            { url: (0, d.toPathString)(p), options: m }
          );
        },
        getSandboxesForRunner: async (t, a, n, s = {}) => {
          let o = '/sandbox/for-runner',
            r = new URL(o, d.DUMMY_BASE_URL),
            i;
          e && (i = e.baseOptions);
          let c = { method: 'GET', ...i, ...s },
            p = {},
            l = {};
          (await (0, d.setBearerAuthToObject)(p, e),
            a !== void 0 && (l.states = a),
            n !== void 0 && (l.skipReconcilingSandboxes = n),
            (p.Accept = 'application/json'),
            t != null && (p['X-Daytona-Organization-ID'] = String(t)),
            (0, d.setSearchParams)(r, l));
          let m = i && i.headers ? i.headers : {};
          return (
            (c.headers = { ...p, ...m, ...s.headers }),
            { url: (0, d.toPathString)(r), options: c }
          );
        },
        getSignedPortPreviewUrl: async (t, a, n, s, o = {}) => {
          ((0, d.assertParamExists)('getSignedPortPreviewUrl', 'sandboxIdOrName', t),
            (0, d.assertParamExists)('getSignedPortPreviewUrl', 'port', a));
          let r = '/sandbox/{sandboxIdOrName}/ports/{port}/signed-preview-url'
              .replace('{sandboxIdOrName}', encodeURIComponent(String(t)))
              .replace('{port}', encodeURIComponent(String(a))),
            i = new URL(r, d.DUMMY_BASE_URL),
            c;
          e && (c = e.baseOptions);
          let p = { method: 'GET', ...c, ...o },
            l = {},
            m = {};
          (await (0, d.setBearerAuthToObject)(l, e),
            s !== void 0 && (m.expiresInSeconds = s),
            (l.Accept = 'application/json'),
            n != null && (l['X-Daytona-Organization-ID'] = String(n)),
            (0, d.setSearchParams)(i, m));
          let f = c && c.headers ? c.headers : {};
          return (
            (p.headers = { ...l, ...f, ...o.headers }),
            { url: (0, d.toPathString)(i), options: p }
          );
        },
        getToolboxProxyUrl: async (t, a, n = {}) => {
          (0, d.assertParamExists)('getToolboxProxyUrl', 'sandboxId', t);
          let s = '/sandbox/{sandboxId}/toolbox-proxy-url'.replace(
              '{sandboxId}',
              encodeURIComponent(String(t)),
            ),
            o = new URL(s, d.DUMMY_BASE_URL),
            r;
          e && (r = e.baseOptions);
          let i = { method: 'GET', ...r, ...n },
            c = {},
            p = {};
          (await (0, d.setBearerAuthToObject)(c, e),
            (c.Accept = 'application/json'),
            a != null && (c['X-Daytona-Organization-ID'] = String(a)),
            (0, d.setSearchParams)(o, p));
          let l = r && r.headers ? r.headers : {};
          return (
            (i.headers = { ...c, ...l, ...n.headers }),
            { url: (0, d.toPathString)(o), options: i }
          );
        },
        listSandboxes: async (
          t,
          a,
          n,
          s,
          o,
          r,
          i,
          c,
          p,
          l,
          m,
          f,
          x,
          S,
          b,
          w,
          E,
          P,
          g,
          v,
          C,
          j,
          k,
          B,
          N,
          z,
          T,
          M,
          H,
          ie,
          J = {},
        ) => {
          let Z = '/sandbox',
            me = new URL(Z, d.DUMMY_BASE_URL),
            be;
          e && (be = e.baseOptions);
          let ve = { method: 'GET', ...be, ...J },
            we = {},
            U = {};
          (await (0, d.setBearerAuthToObject)(we, e),
            a !== void 0 && (U.cursor = a),
            n !== void 0 && (U.limit = n),
            s !== void 0 && (U.id = s),
            o !== void 0 && (U.name = o),
            r !== void 0 && (U.labels = r),
            i !== void 0 && (U.includeErroredDeleted = i),
            c !== void 0 && (U.includeWarm = c),
            p && (U.states = p),
            l && (U.snapshots = l),
            m && (U.regionIds = m),
            f && (U.sandboxClasses = f),
            x !== void 0 && (U.minCpu = x),
            S !== void 0 && (U.maxCpu = S),
            b !== void 0 && (U.minMemoryGiB = b),
            w !== void 0 && (U.maxMemoryGiB = w),
            E !== void 0 && (U.minDiskGiB = E),
            P !== void 0 && (U.maxDiskGiB = P),
            g !== void 0 && (U.minGpu = g),
            v !== void 0 && (U.maxGpu = v),
            C !== void 0 && (U.isPublic = C),
            j !== void 0 && (U.isRecoverable = j),
            k !== void 0 && (U.createdAtAfter = k instanceof Date ? k.toISOString() : k),
            B !== void 0 && (U.createdAtBefore = B instanceof Date ? B.toISOString() : B),
            N !== void 0 && (U.lastEventAfter = N instanceof Date ? N.toISOString() : N),
            z !== void 0 && (U.lastEventBefore = z instanceof Date ? z.toISOString() : z),
            T !== void 0 && (U.autoDestroyAtAfter = T instanceof Date ? T.toISOString() : T),
            M !== void 0 && (U.autoDestroyAtBefore = M instanceof Date ? M.toISOString() : M),
            H !== void 0 && (U.sort = H),
            ie !== void 0 && (U.order = ie),
            (we.Accept = 'application/json'),
            t != null && (we['X-Daytona-Organization-ID'] = String(t)),
            (0, d.setSearchParams)(me, U));
          let ke = be && be.headers ? be.headers : {};
          return (
            (ve.headers = { ...we, ...ke, ...J.headers }),
            { url: (0, d.toPathString)(me), options: ve }
          );
        },
        pauseSandbox: async (t, a, n = {}) => {
          (0, d.assertParamExists)('pauseSandbox', 'sandboxIdOrName', t);
          let s = '/sandbox/{sandboxIdOrName}/pause'.replace(
              '{sandboxIdOrName}',
              encodeURIComponent(String(t)),
            ),
            o = new URL(s, d.DUMMY_BASE_URL),
            r;
          e && (r = e.baseOptions);
          let i = { method: 'POST', ...r, ...n },
            c = {},
            p = {};
          (await (0, d.setBearerAuthToObject)(c, e),
            (c.Accept = 'application/json'),
            a != null && (c['X-Daytona-Organization-ID'] = String(a)),
            (0, d.setSearchParams)(o, p));
          let l = r && r.headers ? r.headers : {};
          return (
            (i.headers = { ...c, ...l, ...n.headers }),
            { url: (0, d.toPathString)(o), options: i }
          );
        },
        recoverSandbox: async (t, a, n, s = {}) => {
          (0, d.assertParamExists)('recoverSandbox', 'sandboxIdOrName', t);
          let o = '/sandbox/{sandboxIdOrName}/recover'.replace(
              '{sandboxIdOrName}',
              encodeURIComponent(String(t)),
            ),
            r = new URL(o, d.DUMMY_BASE_URL),
            i;
          e && (i = e.baseOptions);
          let c = { method: 'POST', ...i, ...s },
            p = {},
            l = {};
          (await (0, d.setBearerAuthToObject)(p, e),
            n !== void 0 && (l.skipStart = n),
            (p.Accept = 'application/json'),
            a != null && (p['X-Daytona-Organization-ID'] = String(a)),
            (0, d.setSearchParams)(r, l));
          let m = i && i.headers ? i.headers : {};
          return (
            (c.headers = { ...p, ...m, ...s.headers }),
            { url: (0, d.toPathString)(r), options: c }
          );
        },
        removeSandboxNodes: async (t, a, n, s = {}) => {
          ((0, d.assertParamExists)('removeSandboxNodes', 'sandboxIdOrName', t),
            (0, d.assertParamExists)('removeSandboxNodes', 'removeGangNodes', a));
          let o = '/sandbox/{sandboxIdOrName}/nodes/remove'.replace(
              '{sandboxIdOrName}',
              encodeURIComponent(String(t)),
            ),
            r = new URL(o, d.DUMMY_BASE_URL),
            i;
          e && (i = e.baseOptions);
          let c = { method: 'POST', ...i, ...s },
            p = {},
            l = {};
          (await (0, d.setBearerAuthToObject)(p, e),
            (p['Content-Type'] = 'application/json'),
            (p.Accept = 'application/json'),
            n != null && (p['X-Daytona-Organization-ID'] = String(n)),
            (0, d.setSearchParams)(r, l));
          let m = i && i.headers ? i.headers : {};
          return (
            (c.headers = { ...p, ...m, ...s.headers }),
            (c.data = (0, d.serializeDataIfNeeded)(a, c, e)),
            { url: (0, d.toPathString)(r), options: c }
          );
        },
        replaceLabels: async (t, a, n, s = {}) => {
          ((0, d.assertParamExists)('replaceLabels', 'sandboxIdOrName', t),
            (0, d.assertParamExists)('replaceLabels', 'sandboxLabels', a));
          let o = '/sandbox/{sandboxIdOrName}/labels'.replace(
              '{sandboxIdOrName}',
              encodeURIComponent(String(t)),
            ),
            r = new URL(o, d.DUMMY_BASE_URL),
            i;
          e && (i = e.baseOptions);
          let c = { method: 'PUT', ...i, ...s },
            p = {},
            l = {};
          (await (0, d.setBearerAuthToObject)(p, e),
            (p['Content-Type'] = 'application/json'),
            (p.Accept = 'application/json'),
            n != null && (p['X-Daytona-Organization-ID'] = String(n)),
            (0, d.setSearchParams)(r, l));
          let m = i && i.headers ? i.headers : {};
          return (
            (c.headers = { ...p, ...m, ...s.headers }),
            (c.data = (0, d.serializeDataIfNeeded)(a, c, e)),
            { url: (0, d.toPathString)(r), options: c }
          );
        },
        replaceSandboxNode: async (t, a, n, s, o = {}) => {
          ((0, d.assertParamExists)('replaceSandboxNode', 'sandboxIdOrName', t),
            (0, d.assertParamExists)('replaceSandboxNode', 'rank', a),
            (0, d.assertParamExists)('replaceSandboxNode', 'replaceGangNode', n));
          let r = '/sandbox/{sandboxIdOrName}/nodes/{rank}/replace'
              .replace('{sandboxIdOrName}', encodeURIComponent(String(t)))
              .replace('{rank}', encodeURIComponent(String(a))),
            i = new URL(r, d.DUMMY_BASE_URL),
            c;
          e && (c = e.baseOptions);
          let p = { method: 'POST', ...c, ...o },
            l = {},
            m = {};
          (await (0, d.setBearerAuthToObject)(l, e),
            (l['Content-Type'] = 'application/json'),
            (l.Accept = 'application/json'),
            s != null && (l['X-Daytona-Organization-ID'] = String(s)),
            (0, d.setSearchParams)(i, m));
          let f = c && c.headers ? c.headers : {};
          return (
            (p.headers = { ...l, ...f, ...o.headers }),
            (p.data = (0, d.serializeDataIfNeeded)(n, p, e)),
            { url: (0, d.toPathString)(i), options: p }
          );
        },
        resizeSandbox: async (t, a, n, s = {}) => {
          ((0, d.assertParamExists)('resizeSandbox', 'sandboxIdOrName', t),
            (0, d.assertParamExists)('resizeSandbox', 'resizeSandbox', a));
          let o = '/sandbox/{sandboxIdOrName}/resize'.replace(
              '{sandboxIdOrName}',
              encodeURIComponent(String(t)),
            ),
            r = new URL(o, d.DUMMY_BASE_URL),
            i;
          e && (i = e.baseOptions);
          let c = { method: 'POST', ...i, ...s },
            p = {},
            l = {};
          (await (0, d.setBearerAuthToObject)(p, e),
            (p['Content-Type'] = 'application/json'),
            (p.Accept = 'application/json'),
            n != null && (p['X-Daytona-Organization-ID'] = String(n)),
            (0, d.setSearchParams)(r, l));
          let m = i && i.headers ? i.headers : {};
          return (
            (c.headers = { ...p, ...m, ...s.headers }),
            (c.data = (0, d.serializeDataIfNeeded)(a, c, e)),
            { url: (0, d.toPathString)(r), options: c }
          );
        },
        resolveSandboxSecrets: async (t, a, n = {}) => {
          (0, d.assertParamExists)('resolveSandboxSecrets', 'sandboxId', t);
          let s = '/sandbox/{sandboxId}/secrets'.replace(
              '{sandboxId}',
              encodeURIComponent(String(t)),
            ),
            o = new URL(s, d.DUMMY_BASE_URL),
            r;
          e && (r = e.baseOptions);
          let i = { method: 'GET', ...r, ...n },
            c = {},
            p = {};
          (await (0, d.setBearerAuthToObject)(c, e),
            (c.Accept = 'application/json'),
            a != null && (c['X-Daytona-Organization-ID'] = String(a)),
            (0, d.setSearchParams)(o, p));
          let l = r && r.headers ? r.headers : {};
          return (
            (i.headers = { ...c, ...l, ...n.headers }),
            { url: (0, d.toPathString)(o), options: i }
          );
        },
        revokeSshAccess: async (t, a, n, s = {}) => {
          (0, d.assertParamExists)('revokeSshAccess', 'sandboxIdOrName', t);
          let o = '/sandbox/{sandboxIdOrName}/ssh-access'.replace(
              '{sandboxIdOrName}',
              encodeURIComponent(String(t)),
            ),
            r = new URL(o, d.DUMMY_BASE_URL),
            i;
          e && (i = e.baseOptions);
          let c = { method: 'DELETE', ...i, ...s },
            p = {},
            l = {};
          (await (0, d.setBearerAuthToObject)(p, e),
            n !== void 0 && (l.token = n),
            (p.Accept = 'application/json'),
            a != null && (p['X-Daytona-Organization-ID'] = String(a)),
            (0, d.setSearchParams)(r, l));
          let m = i && i.headers ? i.headers : {};
          return (
            (c.headers = { ...p, ...m, ...s.headers }),
            { url: (0, d.toPathString)(r), options: c }
          );
        },
        rotateSigningKey: async (t, a, n = {}) => {
          (0, d.assertParamExists)('rotateSigningKey', 'sandboxId', t);
          let s = '/sandbox/{sandboxId}/signing-key/rotate'.replace(
              '{sandboxId}',
              encodeURIComponent(String(t)),
            ),
            o = new URL(s, d.DUMMY_BASE_URL),
            r;
          e && (r = e.baseOptions);
          let i = { method: 'POST', ...r, ...n },
            c = {},
            p = {};
          (await (0, d.setBearerAuthToObject)(c, e),
            (c.Accept = 'application/json'),
            a != null && (c['X-Daytona-Organization-ID'] = String(a)),
            (0, d.setSearchParams)(o, p));
          let l = r && r.headers ? r.headers : {};
          return (
            (i.headers = { ...c, ...l, ...n.headers }),
            { url: (0, d.toPathString)(o), options: i }
          );
        },
        setAutoArchiveInterval: async (t, a, n, s = {}) => {
          ((0, d.assertParamExists)('setAutoArchiveInterval', 'sandboxIdOrName', t),
            (0, d.assertParamExists)('setAutoArchiveInterval', 'interval', a));
          let o = '/sandbox/{sandboxIdOrName}/autoarchive/{interval}'
              .replace('{sandboxIdOrName}', encodeURIComponent(String(t)))
              .replace('{interval}', encodeURIComponent(String(a))),
            r = new URL(o, d.DUMMY_BASE_URL),
            i;
          e && (i = e.baseOptions);
          let c = { method: 'POST', ...i, ...s },
            p = {},
            l = {};
          (await (0, d.setBearerAuthToObject)(p, e),
            (p.Accept = 'application/json'),
            n != null && (p['X-Daytona-Organization-ID'] = String(n)),
            (0, d.setSearchParams)(r, l));
          let m = i && i.headers ? i.headers : {};
          return (
            (c.headers = { ...p, ...m, ...s.headers }),
            { url: (0, d.toPathString)(r), options: c }
          );
        },
        setAutoDeleteInterval: async (t, a, n, s = {}) => {
          ((0, d.assertParamExists)('setAutoDeleteInterval', 'sandboxIdOrName', t),
            (0, d.assertParamExists)('setAutoDeleteInterval', 'interval', a));
          let o = '/sandbox/{sandboxIdOrName}/autodelete/{interval}'
              .replace('{sandboxIdOrName}', encodeURIComponent(String(t)))
              .replace('{interval}', encodeURIComponent(String(a))),
            r = new URL(o, d.DUMMY_BASE_URL),
            i;
          e && (i = e.baseOptions);
          let c = { method: 'POST', ...i, ...s },
            p = {},
            l = {};
          (await (0, d.setBearerAuthToObject)(p, e),
            (p.Accept = 'application/json'),
            n != null && (p['X-Daytona-Organization-ID'] = String(n)),
            (0, d.setSearchParams)(r, l));
          let m = i && i.headers ? i.headers : {};
          return (
            (c.headers = { ...p, ...m, ...s.headers }),
            { url: (0, d.toPathString)(r), options: c }
          );
        },
        setAutoPauseInterval: async (t, a, n, s = {}) => {
          ((0, d.assertParamExists)('setAutoPauseInterval', 'sandboxIdOrName', t),
            (0, d.assertParamExists)('setAutoPauseInterval', 'interval', a));
          let o = '/sandbox/{sandboxIdOrName}/autopause/{interval}'
              .replace('{sandboxIdOrName}', encodeURIComponent(String(t)))
              .replace('{interval}', encodeURIComponent(String(a))),
            r = new URL(o, d.DUMMY_BASE_URL),
            i;
          e && (i = e.baseOptions);
          let c = { method: 'POST', ...i, ...s },
            p = {},
            l = {};
          (await (0, d.setBearerAuthToObject)(p, e),
            (p.Accept = 'application/json'),
            n != null && (p['X-Daytona-Organization-ID'] = String(n)),
            (0, d.setSearchParams)(r, l));
          let m = i && i.headers ? i.headers : {};
          return (
            (c.headers = { ...p, ...m, ...s.headers }),
            { url: (0, d.toPathString)(r), options: c }
          );
        },
        setAutostopInterval: async (t, a, n, s = {}) => {
          ((0, d.assertParamExists)('setAutostopInterval', 'sandboxIdOrName', t),
            (0, d.assertParamExists)('setAutostopInterval', 'interval', a));
          let o = '/sandbox/{sandboxIdOrName}/autostop/{interval}'
              .replace('{sandboxIdOrName}', encodeURIComponent(String(t)))
              .replace('{interval}', encodeURIComponent(String(a))),
            r = new URL(o, d.DUMMY_BASE_URL),
            i;
          e && (i = e.baseOptions);
          let c = { method: 'POST', ...i, ...s },
            p = {},
            l = {};
          (await (0, d.setBearerAuthToObject)(p, e),
            (p.Accept = 'application/json'),
            n != null && (p['X-Daytona-Organization-ID'] = String(n)),
            (0, d.setSearchParams)(r, l));
          let m = i && i.headers ? i.headers : {};
          return (
            (c.headers = { ...p, ...m, ...s.headers }),
            { url: (0, d.toPathString)(r), options: c }
          );
        },
        setTtl: async (t, a, n, s = {}) => {
          ((0, d.assertParamExists)('setTtl', 'sandboxIdOrName', t),
            (0, d.assertParamExists)('setTtl', 'ttlMinutes', a));
          let o = '/sandbox/{sandboxIdOrName}/ttl/{ttlMinutes}'
              .replace('{sandboxIdOrName}', encodeURIComponent(String(t)))
              .replace('{ttlMinutes}', encodeURIComponent(String(a))),
            r = new URL(o, d.DUMMY_BASE_URL),
            i;
          e && (i = e.baseOptions);
          let c = { method: 'POST', ...i, ...s },
            p = {},
            l = {};
          (await (0, d.setBearerAuthToObject)(p, e),
            (p.Accept = 'application/json'),
            n != null && (p['X-Daytona-Organization-ID'] = String(n)),
            (0, d.setSearchParams)(r, l));
          let m = i && i.headers ? i.headers : {};
          return (
            (c.headers = { ...p, ...m, ...s.headers }),
            { url: (0, d.toPathString)(r), options: c }
          );
        },
        startSandbox: async (t, a, n = {}) => {
          (0, d.assertParamExists)('startSandbox', 'sandboxIdOrName', t);
          let s = '/sandbox/{sandboxIdOrName}/start'.replace(
              '{sandboxIdOrName}',
              encodeURIComponent(String(t)),
            ),
            o = new URL(s, d.DUMMY_BASE_URL),
            r;
          e && (r = e.baseOptions);
          let i = { method: 'POST', ...r, ...n },
            c = {},
            p = {};
          (await (0, d.setBearerAuthToObject)(c, e),
            (c.Accept = 'application/json'),
            a != null && (c['X-Daytona-Organization-ID'] = String(a)),
            (0, d.setSearchParams)(o, p));
          let l = r && r.headers ? r.headers : {};
          return (
            (i.headers = { ...c, ...l, ...n.headers }),
            { url: (0, d.toPathString)(o), options: i }
          );
        },
        stopSandbox: async (t, a, n, s = {}) => {
          (0, d.assertParamExists)('stopSandbox', 'sandboxIdOrName', t);
          let o = '/sandbox/{sandboxIdOrName}/stop'.replace(
              '{sandboxIdOrName}',
              encodeURIComponent(String(t)),
            ),
            r = new URL(o, d.DUMMY_BASE_URL),
            i;
          e && (i = e.baseOptions);
          let c = { method: 'POST', ...i, ...s },
            p = {},
            l = {};
          (await (0, d.setBearerAuthToObject)(p, e),
            n !== void 0 && (l.force = n),
            (p.Accept = 'application/json'),
            a != null && (p['X-Daytona-Organization-ID'] = String(a)),
            (0, d.setSearchParams)(r, l));
          let m = i && i.headers ? i.headers : {};
          return (
            (c.headers = { ...p, ...m, ...s.headers }),
            { url: (0, d.toPathString)(r), options: c }
          );
        },
        updateLastActivity: async (t, a, n, s = {}) => {
          (0, d.assertParamExists)('updateLastActivity', 'sandboxId', t);
          let o = '/sandbox/{sandboxId}/last-activity'.replace(
              '{sandboxId}',
              encodeURIComponent(String(t)),
            ),
            r = new URL(o, d.DUMMY_BASE_URL),
            i;
          e && (i = e.baseOptions);
          let c = { method: 'POST', ...i, ...s },
            p = {},
            l = {};
          (await (0, d.setBearerAuthToObject)(p, e),
            (p['Content-Type'] = 'application/json'),
            a != null && (p['X-Daytona-Organization-ID'] = String(a)),
            (0, d.setSearchParams)(r, l));
          let m = i && i.headers ? i.headers : {};
          return (
            (c.headers = { ...p, ...m, ...s.headers }),
            (c.data = (0, d.serializeDataIfNeeded)(n, c, e)),
            { url: (0, d.toPathString)(r), options: c }
          );
        },
        updateNetworkSettings: async (t, a, n, s = {}) => {
          ((0, d.assertParamExists)('updateNetworkSettings', 'sandboxIdOrName', t),
            (0, d.assertParamExists)('updateNetworkSettings', 'updateSandboxNetworkSettings', a));
          let o = '/sandbox/{sandboxIdOrName}/network-settings'.replace(
              '{sandboxIdOrName}',
              encodeURIComponent(String(t)),
            ),
            r = new URL(o, d.DUMMY_BASE_URL),
            i;
          e && (i = e.baseOptions);
          let c = { method: 'POST', ...i, ...s },
            p = {},
            l = {};
          (await (0, d.setBearerAuthToObject)(p, e),
            (p['Content-Type'] = 'application/json'),
            (p.Accept = 'application/json'),
            n != null && (p['X-Daytona-Organization-ID'] = String(n)),
            (0, d.setSearchParams)(r, l));
          let m = i && i.headers ? i.headers : {};
          return (
            (c.headers = { ...p, ...m, ...s.headers }),
            (c.data = (0, d.serializeDataIfNeeded)(a, c, e)),
            { url: (0, d.toPathString)(r), options: c }
          );
        },
        updatePublicStatus: async (t, a, n, s = {}) => {
          ((0, d.assertParamExists)('updatePublicStatus', 'sandboxIdOrName', t),
            (0, d.assertParamExists)('updatePublicStatus', 'isPublic', a));
          let o = '/sandbox/{sandboxIdOrName}/public/{isPublic}'
              .replace('{sandboxIdOrName}', encodeURIComponent(String(t)))
              .replace('{isPublic}', encodeURIComponent(String(a))),
            r = new URL(o, d.DUMMY_BASE_URL),
            i;
          e && (i = e.baseOptions);
          let c = { method: 'POST', ...i, ...s },
            p = {},
            l = {};
          (await (0, d.setBearerAuthToObject)(p, e),
            (p.Accept = 'application/json'),
            n != null && (p['X-Daytona-Organization-ID'] = String(n)),
            (0, d.setSearchParams)(r, l));
          let m = i && i.headers ? i.headers : {};
          return (
            (c.headers = { ...p, ...m, ...s.headers }),
            { url: (0, d.toPathString)(r), options: c }
          );
        },
        updateSandboxSecrets: async (t, a, n, s = {}) => {
          ((0, d.assertParamExists)('updateSandboxSecrets', 'sandboxIdOrName', t),
            (0, d.assertParamExists)('updateSandboxSecrets', 'updateSandboxSecrets', a));
          let o = '/sandbox/{sandboxIdOrName}/secrets'.replace(
              '{sandboxIdOrName}',
              encodeURIComponent(String(t)),
            ),
            r = new URL(o, d.DUMMY_BASE_URL),
            i;
          e && (i = e.baseOptions);
          let c = { method: 'PUT', ...i, ...s },
            p = {},
            l = {};
          (await (0, d.setBearerAuthToObject)(p, e),
            (p['Content-Type'] = 'application/json'),
            (p.Accept = 'application/json'),
            n != null && (p['X-Daytona-Organization-ID'] = String(n)),
            (0, d.setSearchParams)(r, l));
          let m = i && i.headers ? i.headers : {};
          return (
            (c.headers = { ...p, ...m, ...s.headers }),
            (c.data = (0, d.serializeDataIfNeeded)(a, c, e)),
            { url: (0, d.toPathString)(r), options: c }
          );
        },
        updateSandboxState: async (t, a, n, s = {}) => {
          ((0, d.assertParamExists)('updateSandboxState', 'sandboxId', t),
            (0, d.assertParamExists)('updateSandboxState', 'updateSandboxStateDto', a));
          let o = '/sandbox/{sandboxId}/state'.replace(
              '{sandboxId}',
              encodeURIComponent(String(t)),
            ),
            r = new URL(o, d.DUMMY_BASE_URL),
            i;
          e && (i = e.baseOptions);
          let c = { method: 'PUT', ...i, ...s },
            p = {},
            l = {};
          (await (0, d.setBearerAuthToObject)(p, e),
            (p['Content-Type'] = 'application/json'),
            n != null && (p['X-Daytona-Organization-ID'] = String(n)),
            (0, d.setSearchParams)(r, l));
          let m = i && i.headers ? i.headers : {};
          return (
            (c.headers = { ...p, ...m, ...s.headers }),
            (c.data = (0, d.serializeDataIfNeeded)(a, c, e)),
            { url: (0, d.toPathString)(r), options: c }
          );
        },
        validateSshAccess: async (t, a, n = {}) => {
          (0, d.assertParamExists)('validateSshAccess', 'token', t);
          let s = '/sandbox/ssh-access/validate',
            o = new URL(s, d.DUMMY_BASE_URL),
            r;
          e && (r = e.baseOptions);
          let i = { method: 'GET', ...r, ...n },
            c = {},
            p = {};
          (await (0, d.setBearerAuthToObject)(c, e),
            t !== void 0 && (p.token = t),
            (c.Accept = 'application/json'),
            a != null && (c['X-Daytona-Organization-ID'] = String(a)),
            (0, d.setSearchParams)(o, p));
          let l = r && r.headers ? r.headers : {};
          return (
            (i.headers = { ...c, ...l, ...n.headers }),
            { url: (0, d.toPathString)(o), options: i }
          );
        },
      };
    };
  R.SandboxApiAxiosParamCreator = hh;
  var bh = function (e) {
    let t = (0, R.SandboxApiAxiosParamCreator)(e);
    return {
      async addSandboxNodes(a, n, s, o) {
        let r = await t.addSandboxNodes(a, n, s, o),
          i = e?.serverIndex ?? 0,
          c = y.operationServerMap['SandboxApi.addSandboxNodes']?.[i]?.url;
        return (p, l) => (0, d.createRequestFunction)(r, I.default, y.BASE_PATH, e)(p, c || l);
      },
      async archiveSandbox(a, n, s) {
        let o = await t.archiveSandbox(a, n, s),
          r = e?.serverIndex ?? 0,
          i = y.operationServerMap['SandboxApi.archiveSandbox']?.[r]?.url;
        return (c, p) => (0, d.createRequestFunction)(o, I.default, y.BASE_PATH, e)(c, i || p);
      },
      async createBackup(a, n, s) {
        let o = await t.createBackup(a, n, s),
          r = e?.serverIndex ?? 0,
          i = y.operationServerMap['SandboxApi.createBackup']?.[r]?.url;
        return (c, p) => (0, d.createRequestFunction)(o, I.default, y.BASE_PATH, e)(c, i || p);
      },
      async createSandbox(a, n, s) {
        let o = await t.createSandbox(a, n, s),
          r = e?.serverIndex ?? 0,
          i = y.operationServerMap['SandboxApi.createSandbox']?.[r]?.url;
        return (c, p) => (0, d.createRequestFunction)(o, I.default, y.BASE_PATH, e)(c, i || p);
      },
      async createSandboxSnapshot(a, n, s, o) {
        let r = await t.createSandboxSnapshot(a, n, s, o),
          i = e?.serverIndex ?? 0,
          c = y.operationServerMap['SandboxApi.createSandboxSnapshot']?.[i]?.url;
        return (p, l) => (0, d.createRequestFunction)(r, I.default, y.BASE_PATH, e)(p, c || l);
      },
      async createSshAccess(a, n, s, o) {
        let r = await t.createSshAccess(a, n, s, o),
          i = e?.serverIndex ?? 0,
          c = y.operationServerMap['SandboxApi.createSshAccess']?.[i]?.url;
        return (p, l) => (0, d.createRequestFunction)(r, I.default, y.BASE_PATH, e)(p, c || l);
      },
      async deleteSandbox(a, n, s) {
        let o = await t.deleteSandbox(a, n, s),
          r = e?.serverIndex ?? 0,
          i = y.operationServerMap['SandboxApi.deleteSandbox']?.[r]?.url;
        return (c, p) => (0, d.createRequestFunction)(o, I.default, y.BASE_PATH, e)(c, i || p);
      },
      async expireSignedPortPreviewUrl(a, n, s, o, r) {
        let i = await t.expireSignedPortPreviewUrl(a, n, s, o, r),
          c = e?.serverIndex ?? 0,
          p = y.operationServerMap['SandboxApi.expireSignedPortPreviewUrl']?.[c]?.url;
        return (l, m) => (0, d.createRequestFunction)(i, I.default, y.BASE_PATH, e)(l, p || m);
      },
      async forkSandbox(a, n, s, o) {
        let r = await t.forkSandbox(a, n, s, o),
          i = e?.serverIndex ?? 0,
          c = y.operationServerMap['SandboxApi.forkSandbox']?.[i]?.url;
        return (p, l) => (0, d.createRequestFunction)(r, I.default, y.BASE_PATH, e)(p, c || l);
      },
      async getBuildLogs(a, n, s, o) {
        let r = await t.getBuildLogs(a, n, s, o),
          i = e?.serverIndex ?? 0,
          c = y.operationServerMap['SandboxApi.getBuildLogs']?.[i]?.url;
        return (p, l) => (0, d.createRequestFunction)(r, I.default, y.BASE_PATH, e)(p, c || l);
      },
      async getBuildLogsUrl(a, n, s) {
        let o = await t.getBuildLogsUrl(a, n, s),
          r = e?.serverIndex ?? 0,
          i = y.operationServerMap['SandboxApi.getBuildLogsUrl']?.[r]?.url;
        return (c, p) => (0, d.createRequestFunction)(o, I.default, y.BASE_PATH, e)(c, i || p);
      },
      async getGangMembershipOperation(a, n, s, o) {
        let r = await t.getGangMembershipOperation(a, n, s, o),
          i = e?.serverIndex ?? 0,
          c = y.operationServerMap['SandboxApi.getGangMembershipOperation']?.[i]?.url;
        return (p, l) => (0, d.createRequestFunction)(r, I.default, y.BASE_PATH, e)(p, c || l);
      },
      async getOrganizationBySandboxId(a, n, s) {
        let o = await t.getOrganizationBySandboxId(a, n, s),
          r = e?.serverIndex ?? 0,
          i = y.operationServerMap['SandboxApi.getOrganizationBySandboxId']?.[r]?.url;
        return (c, p) => (0, d.createRequestFunction)(o, I.default, y.BASE_PATH, e)(c, i || p);
      },
      async getPortPreviewUrl(a, n, s, o) {
        let r = await t.getPortPreviewUrl(a, n, s, o),
          i = e?.serverIndex ?? 0,
          c = y.operationServerMap['SandboxApi.getPortPreviewUrl']?.[i]?.url;
        return (p, l) => (0, d.createRequestFunction)(r, I.default, y.BASE_PATH, e)(p, c || l);
      },
      async getRegionQuotaBySandboxId(a, n, s) {
        let o = await t.getRegionQuotaBySandboxId(a, n, s),
          r = e?.serverIndex ?? 0,
          i = y.operationServerMap['SandboxApi.getRegionQuotaBySandboxId']?.[r]?.url;
        return (c, p) => (0, d.createRequestFunction)(o, I.default, y.BASE_PATH, e)(c, i || p);
      },
      async getSandbox(a, n, s, o) {
        let r = await t.getSandbox(a, n, s, o),
          i = e?.serverIndex ?? 0,
          c = y.operationServerMap['SandboxApi.getSandbox']?.[i]?.url;
        return (p, l) => (0, d.createRequestFunction)(r, I.default, y.BASE_PATH, e)(p, c || l);
      },
      async getSandboxAncestors(a, n, s) {
        let o = await t.getSandboxAncestors(a, n, s),
          r = e?.serverIndex ?? 0,
          i = y.operationServerMap['SandboxApi.getSandboxAncestors']?.[r]?.url;
        return (c, p) => (0, d.createRequestFunction)(o, I.default, y.BASE_PATH, e)(c, i || p);
      },
      async getSandboxForks(a, n, s, o) {
        let r = await t.getSandboxForks(a, n, s, o),
          i = e?.serverIndex ?? 0,
          c = y.operationServerMap['SandboxApi.getSandboxForks']?.[i]?.url;
        return (p, l) => (0, d.createRequestFunction)(r, I.default, y.BASE_PATH, e)(p, c || l);
      },
      async getSandboxLogs(a, n, s, o, r, i, c, p, l) {
        let m = await t.getSandboxLogs(a, n, s, o, r, i, c, p, l),
          f = e?.serverIndex ?? 0,
          x = y.operationServerMap['SandboxApi.getSandboxLogs']?.[f]?.url;
        return (S, b) => (0, d.createRequestFunction)(m, I.default, y.BASE_PATH, e)(S, x || b);
      },
      async getSandboxMetrics(a, n, s, o, r, i) {
        let c = await t.getSandboxMetrics(a, n, s, o, r, i),
          p = e?.serverIndex ?? 0,
          l = y.operationServerMap['SandboxApi.getSandboxMetrics']?.[p]?.url;
        return (m, f) => (0, d.createRequestFunction)(c, I.default, y.BASE_PATH, e)(m, l || f);
      },
      async getSandboxParent(a, n, s) {
        let o = await t.getSandboxParent(a, n, s),
          r = e?.serverIndex ?? 0,
          i = y.operationServerMap['SandboxApi.getSandboxParent']?.[r]?.url;
        return (c, p) => (0, d.createRequestFunction)(o, I.default, y.BASE_PATH, e)(c, i || p);
      },
      async getSandboxSigningKey(a, n, s) {
        let o = await t.getSandboxSigningKey(a, n, s),
          r = e?.serverIndex ?? 0,
          i = y.operationServerMap['SandboxApi.getSandboxSigningKey']?.[r]?.url;
        return (c, p) => (0, d.createRequestFunction)(o, I.default, y.BASE_PATH, e)(c, i || p);
      },
      async getSandboxTraceSpans(a, n, s, o) {
        let r = await t.getSandboxTraceSpans(a, n, s, o),
          i = e?.serverIndex ?? 0,
          c = y.operationServerMap['SandboxApi.getSandboxTraceSpans']?.[i]?.url;
        return (p, l) => (0, d.createRequestFunction)(r, I.default, y.BASE_PATH, e)(p, c || l);
      },
      async getSandboxTraces(a, n, s, o, r, i, c) {
        let p = await t.getSandboxTraces(a, n, s, o, r, i, c),
          l = e?.serverIndex ?? 0,
          m = y.operationServerMap['SandboxApi.getSandboxTraces']?.[l]?.url;
        return (f, x) => (0, d.createRequestFunction)(p, I.default, y.BASE_PATH, e)(f, m || x);
      },
      async getSandboxesForRunner(a, n, s, o) {
        let r = await t.getSandboxesForRunner(a, n, s, o),
          i = e?.serverIndex ?? 0,
          c = y.operationServerMap['SandboxApi.getSandboxesForRunner']?.[i]?.url;
        return (p, l) => (0, d.createRequestFunction)(r, I.default, y.BASE_PATH, e)(p, c || l);
      },
      async getSignedPortPreviewUrl(a, n, s, o, r) {
        let i = await t.getSignedPortPreviewUrl(a, n, s, o, r),
          c = e?.serverIndex ?? 0,
          p = y.operationServerMap['SandboxApi.getSignedPortPreviewUrl']?.[c]?.url;
        return (l, m) => (0, d.createRequestFunction)(i, I.default, y.BASE_PATH, e)(l, p || m);
      },
      async getToolboxProxyUrl(a, n, s) {
        let o = await t.getToolboxProxyUrl(a, n, s),
          r = e?.serverIndex ?? 0,
          i = y.operationServerMap['SandboxApi.getToolboxProxyUrl']?.[r]?.url;
        return (c, p) => (0, d.createRequestFunction)(o, I.default, y.BASE_PATH, e)(c, i || p);
      },
      async listSandboxes(
        a,
        n,
        s,
        o,
        r,
        i,
        c,
        p,
        l,
        m,
        f,
        x,
        S,
        b,
        w,
        E,
        P,
        g,
        v,
        C,
        j,
        k,
        B,
        N,
        z,
        T,
        M,
        H,
        ie,
        J,
        Z,
      ) {
        let me = await t.listSandboxes(
            a,
            n,
            s,
            o,
            r,
            i,
            c,
            p,
            l,
            m,
            f,
            x,
            S,
            b,
            w,
            E,
            P,
            g,
            v,
            C,
            j,
            k,
            B,
            N,
            z,
            T,
            M,
            H,
            ie,
            J,
            Z,
          ),
          be = e?.serverIndex ?? 0,
          ve = y.operationServerMap['SandboxApi.listSandboxes']?.[be]?.url;
        return (we, U) => (0, d.createRequestFunction)(me, I.default, y.BASE_PATH, e)(we, ve || U);
      },
      async pauseSandbox(a, n, s) {
        let o = await t.pauseSandbox(a, n, s),
          r = e?.serverIndex ?? 0,
          i = y.operationServerMap['SandboxApi.pauseSandbox']?.[r]?.url;
        return (c, p) => (0, d.createRequestFunction)(o, I.default, y.BASE_PATH, e)(c, i || p);
      },
      async recoverSandbox(a, n, s, o) {
        let r = await t.recoverSandbox(a, n, s, o),
          i = e?.serverIndex ?? 0,
          c = y.operationServerMap['SandboxApi.recoverSandbox']?.[i]?.url;
        return (p, l) => (0, d.createRequestFunction)(r, I.default, y.BASE_PATH, e)(p, c || l);
      },
      async removeSandboxNodes(a, n, s, o) {
        let r = await t.removeSandboxNodes(a, n, s, o),
          i = e?.serverIndex ?? 0,
          c = y.operationServerMap['SandboxApi.removeSandboxNodes']?.[i]?.url;
        return (p, l) => (0, d.createRequestFunction)(r, I.default, y.BASE_PATH, e)(p, c || l);
      },
      async replaceLabels(a, n, s, o) {
        let r = await t.replaceLabels(a, n, s, o),
          i = e?.serverIndex ?? 0,
          c = y.operationServerMap['SandboxApi.replaceLabels']?.[i]?.url;
        return (p, l) => (0, d.createRequestFunction)(r, I.default, y.BASE_PATH, e)(p, c || l);
      },
      async replaceSandboxNode(a, n, s, o, r) {
        let i = await t.replaceSandboxNode(a, n, s, o, r),
          c = e?.serverIndex ?? 0,
          p = y.operationServerMap['SandboxApi.replaceSandboxNode']?.[c]?.url;
        return (l, m) => (0, d.createRequestFunction)(i, I.default, y.BASE_PATH, e)(l, p || m);
      },
      async resizeSandbox(a, n, s, o) {
        let r = await t.resizeSandbox(a, n, s, o),
          i = e?.serverIndex ?? 0,
          c = y.operationServerMap['SandboxApi.resizeSandbox']?.[i]?.url;
        return (p, l) => (0, d.createRequestFunction)(r, I.default, y.BASE_PATH, e)(p, c || l);
      },
      async resolveSandboxSecrets(a, n, s) {
        let o = await t.resolveSandboxSecrets(a, n, s),
          r = e?.serverIndex ?? 0,
          i = y.operationServerMap['SandboxApi.resolveSandboxSecrets']?.[r]?.url;
        return (c, p) => (0, d.createRequestFunction)(o, I.default, y.BASE_PATH, e)(c, i || p);
      },
      async revokeSshAccess(a, n, s, o) {
        let r = await t.revokeSshAccess(a, n, s, o),
          i = e?.serverIndex ?? 0,
          c = y.operationServerMap['SandboxApi.revokeSshAccess']?.[i]?.url;
        return (p, l) => (0, d.createRequestFunction)(r, I.default, y.BASE_PATH, e)(p, c || l);
      },
      async rotateSigningKey(a, n, s) {
        let o = await t.rotateSigningKey(a, n, s),
          r = e?.serverIndex ?? 0,
          i = y.operationServerMap['SandboxApi.rotateSigningKey']?.[r]?.url;
        return (c, p) => (0, d.createRequestFunction)(o, I.default, y.BASE_PATH, e)(c, i || p);
      },
      async setAutoArchiveInterval(a, n, s, o) {
        let r = await t.setAutoArchiveInterval(a, n, s, o),
          i = e?.serverIndex ?? 0,
          c = y.operationServerMap['SandboxApi.setAutoArchiveInterval']?.[i]?.url;
        return (p, l) => (0, d.createRequestFunction)(r, I.default, y.BASE_PATH, e)(p, c || l);
      },
      async setAutoDeleteInterval(a, n, s, o) {
        let r = await t.setAutoDeleteInterval(a, n, s, o),
          i = e?.serverIndex ?? 0,
          c = y.operationServerMap['SandboxApi.setAutoDeleteInterval']?.[i]?.url;
        return (p, l) => (0, d.createRequestFunction)(r, I.default, y.BASE_PATH, e)(p, c || l);
      },
      async setAutoPauseInterval(a, n, s, o) {
        let r = await t.setAutoPauseInterval(a, n, s, o),
          i = e?.serverIndex ?? 0,
          c = y.operationServerMap['SandboxApi.setAutoPauseInterval']?.[i]?.url;
        return (p, l) => (0, d.createRequestFunction)(r, I.default, y.BASE_PATH, e)(p, c || l);
      },
      async setAutostopInterval(a, n, s, o) {
        let r = await t.setAutostopInterval(a, n, s, o),
          i = e?.serverIndex ?? 0,
          c = y.operationServerMap['SandboxApi.setAutostopInterval']?.[i]?.url;
        return (p, l) => (0, d.createRequestFunction)(r, I.default, y.BASE_PATH, e)(p, c || l);
      },
      async setTtl(a, n, s, o) {
        let r = await t.setTtl(a, n, s, o),
          i = e?.serverIndex ?? 0,
          c = y.operationServerMap['SandboxApi.setTtl']?.[i]?.url;
        return (p, l) => (0, d.createRequestFunction)(r, I.default, y.BASE_PATH, e)(p, c || l);
      },
      async startSandbox(a, n, s) {
        let o = await t.startSandbox(a, n, s),
          r = e?.serverIndex ?? 0,
          i = y.operationServerMap['SandboxApi.startSandbox']?.[r]?.url;
        return (c, p) => (0, d.createRequestFunction)(o, I.default, y.BASE_PATH, e)(c, i || p);
      },
      async stopSandbox(a, n, s, o) {
        let r = await t.stopSandbox(a, n, s, o),
          i = e?.serverIndex ?? 0,
          c = y.operationServerMap['SandboxApi.stopSandbox']?.[i]?.url;
        return (p, l) => (0, d.createRequestFunction)(r, I.default, y.BASE_PATH, e)(p, c || l);
      },
      async updateLastActivity(a, n, s, o) {
        let r = await t.updateLastActivity(a, n, s, o),
          i = e?.serverIndex ?? 0,
          c = y.operationServerMap['SandboxApi.updateLastActivity']?.[i]?.url;
        return (p, l) => (0, d.createRequestFunction)(r, I.default, y.BASE_PATH, e)(p, c || l);
      },
      async updateNetworkSettings(a, n, s, o) {
        let r = await t.updateNetworkSettings(a, n, s, o),
          i = e?.serverIndex ?? 0,
          c = y.operationServerMap['SandboxApi.updateNetworkSettings']?.[i]?.url;
        return (p, l) => (0, d.createRequestFunction)(r, I.default, y.BASE_PATH, e)(p, c || l);
      },
      async updatePublicStatus(a, n, s, o) {
        let r = await t.updatePublicStatus(a, n, s, o),
          i = e?.serverIndex ?? 0,
          c = y.operationServerMap['SandboxApi.updatePublicStatus']?.[i]?.url;
        return (p, l) => (0, d.createRequestFunction)(r, I.default, y.BASE_PATH, e)(p, c || l);
      },
      async updateSandboxSecrets(a, n, s, o) {
        let r = await t.updateSandboxSecrets(a, n, s, o),
          i = e?.serverIndex ?? 0,
          c = y.operationServerMap['SandboxApi.updateSandboxSecrets']?.[i]?.url;
        return (p, l) => (0, d.createRequestFunction)(r, I.default, y.BASE_PATH, e)(p, c || l);
      },
      async updateSandboxState(a, n, s, o) {
        let r = await t.updateSandboxState(a, n, s, o),
          i = e?.serverIndex ?? 0,
          c = y.operationServerMap['SandboxApi.updateSandboxState']?.[i]?.url;
        return (p, l) => (0, d.createRequestFunction)(r, I.default, y.BASE_PATH, e)(p, c || l);
      },
      async validateSshAccess(a, n, s) {
        let o = await t.validateSshAccess(a, n, s),
          r = e?.serverIndex ?? 0,
          i = y.operationServerMap['SandboxApi.validateSshAccess']?.[r]?.url;
        return (c, p) => (0, d.createRequestFunction)(o, I.default, y.BASE_PATH, e)(c, i || p);
      },
    };
  };
  R.SandboxApiFp = bh;
  var vh = function (e, t, a) {
    let n = (0, R.SandboxApiFp)(e);
    return {
      addSandboxNodes(s, o, r, i) {
        return n.addSandboxNodes(s, o, r, i).then((c) => c(a, t));
      },
      archiveSandbox(s, o, r) {
        return n.archiveSandbox(s, o, r).then((i) => i(a, t));
      },
      createBackup(s, o, r) {
        return n.createBackup(s, o, r).then((i) => i(a, t));
      },
      createSandbox(s, o, r) {
        return n.createSandbox(s, o, r).then((i) => i(a, t));
      },
      createSandboxSnapshot(s, o, r, i) {
        return n.createSandboxSnapshot(s, o, r, i).then((c) => c(a, t));
      },
      createSshAccess(s, o, r, i) {
        return n.createSshAccess(s, o, r, i).then((c) => c(a, t));
      },
      deleteSandbox(s, o, r) {
        return n.deleteSandbox(s, o, r).then((i) => i(a, t));
      },
      expireSignedPortPreviewUrl(s, o, r, i, c) {
        return n.expireSignedPortPreviewUrl(s, o, r, i, c).then((p) => p(a, t));
      },
      forkSandbox(s, o, r, i) {
        return n.forkSandbox(s, o, r, i).then((c) => c(a, t));
      },
      getBuildLogs(s, o, r, i) {
        return n.getBuildLogs(s, o, r, i).then((c) => c(a, t));
      },
      getBuildLogsUrl(s, o, r) {
        return n.getBuildLogsUrl(s, o, r).then((i) => i(a, t));
      },
      getGangMembershipOperation(s, o, r, i) {
        return n.getGangMembershipOperation(s, o, r, i).then((c) => c(a, t));
      },
      getOrganizationBySandboxId(s, o, r) {
        return n.getOrganizationBySandboxId(s, o, r).then((i) => i(a, t));
      },
      getPortPreviewUrl(s, o, r, i) {
        return n.getPortPreviewUrl(s, o, r, i).then((c) => c(a, t));
      },
      getRegionQuotaBySandboxId(s, o, r) {
        return n.getRegionQuotaBySandboxId(s, o, r).then((i) => i(a, t));
      },
      getSandbox(s, o, r, i) {
        return n.getSandbox(s, o, r, i).then((c) => c(a, t));
      },
      getSandboxAncestors(s, o, r) {
        return n.getSandboxAncestors(s, o, r).then((i) => i(a, t));
      },
      getSandboxForks(s, o, r, i) {
        return n.getSandboxForks(s, o, r, i).then((c) => c(a, t));
      },
      getSandboxLogs(s, o, r, i, c, p, l, m, f) {
        return n.getSandboxLogs(s, o, r, i, c, p, l, m, f).then((x) => x(a, t));
      },
      getSandboxMetrics(s, o, r, i, c, p) {
        return n.getSandboxMetrics(s, o, r, i, c, p).then((l) => l(a, t));
      },
      getSandboxParent(s, o, r) {
        return n.getSandboxParent(s, o, r).then((i) => i(a, t));
      },
      getSandboxSigningKey(s, o, r) {
        return n.getSandboxSigningKey(s, o, r).then((i) => i(a, t));
      },
      getSandboxTraceSpans(s, o, r, i) {
        return n.getSandboxTraceSpans(s, o, r, i).then((c) => c(a, t));
      },
      getSandboxTraces(s, o, r, i, c, p, l) {
        return n.getSandboxTraces(s, o, r, i, c, p, l).then((m) => m(a, t));
      },
      getSandboxesForRunner(s, o, r, i) {
        return n.getSandboxesForRunner(s, o, r, i).then((c) => c(a, t));
      },
      getSignedPortPreviewUrl(s, o, r, i, c) {
        return n.getSignedPortPreviewUrl(s, o, r, i, c).then((p) => p(a, t));
      },
      getToolboxProxyUrl(s, o, r) {
        return n.getToolboxProxyUrl(s, o, r).then((i) => i(a, t));
      },
      listSandboxes(
        s,
        o,
        r,
        i,
        c,
        p,
        l,
        m,
        f,
        x,
        S,
        b,
        w,
        E,
        P,
        g,
        v,
        C,
        j,
        k,
        B,
        N,
        z,
        T,
        M,
        H,
        ie,
        J,
        Z,
        me,
        be,
      ) {
        return n
          .listSandboxes(
            s,
            o,
            r,
            i,
            c,
            p,
            l,
            m,
            f,
            x,
            S,
            b,
            w,
            E,
            P,
            g,
            v,
            C,
            j,
            k,
            B,
            N,
            z,
            T,
            M,
            H,
            ie,
            J,
            Z,
            me,
            be,
          )
          .then((ve) => ve(a, t));
      },
      pauseSandbox(s, o, r) {
        return n.pauseSandbox(s, o, r).then((i) => i(a, t));
      },
      recoverSandbox(s, o, r, i) {
        return n.recoverSandbox(s, o, r, i).then((c) => c(a, t));
      },
      removeSandboxNodes(s, o, r, i) {
        return n.removeSandboxNodes(s, o, r, i).then((c) => c(a, t));
      },
      replaceLabels(s, o, r, i) {
        return n.replaceLabels(s, o, r, i).then((c) => c(a, t));
      },
      replaceSandboxNode(s, o, r, i, c) {
        return n.replaceSandboxNode(s, o, r, i, c).then((p) => p(a, t));
      },
      resizeSandbox(s, o, r, i) {
        return n.resizeSandbox(s, o, r, i).then((c) => c(a, t));
      },
      resolveSandboxSecrets(s, o, r) {
        return n.resolveSandboxSecrets(s, o, r).then((i) => i(a, t));
      },
      revokeSshAccess(s, o, r, i) {
        return n.revokeSshAccess(s, o, r, i).then((c) => c(a, t));
      },
      rotateSigningKey(s, o, r) {
        return n.rotateSigningKey(s, o, r).then((i) => i(a, t));
      },
      setAutoArchiveInterval(s, o, r, i) {
        return n.setAutoArchiveInterval(s, o, r, i).then((c) => c(a, t));
      },
      setAutoDeleteInterval(s, o, r, i) {
        return n.setAutoDeleteInterval(s, o, r, i).then((c) => c(a, t));
      },
      setAutoPauseInterval(s, o, r, i) {
        return n.setAutoPauseInterval(s, o, r, i).then((c) => c(a, t));
      },
      setAutostopInterval(s, o, r, i) {
        return n.setAutostopInterval(s, o, r, i).then((c) => c(a, t));
      },
      setTtl(s, o, r, i) {
        return n.setTtl(s, o, r, i).then((c) => c(a, t));
      },
      startSandbox(s, o, r) {
        return n.startSandbox(s, o, r).then((i) => i(a, t));
      },
      stopSandbox(s, o, r, i) {
        return n.stopSandbox(s, o, r, i).then((c) => c(a, t));
      },
      updateLastActivity(s, o, r, i) {
        return n.updateLastActivity(s, o, r, i).then((c) => c(a, t));
      },
      updateNetworkSettings(s, o, r, i) {
        return n.updateNetworkSettings(s, o, r, i).then((c) => c(a, t));
      },
      updatePublicStatus(s, o, r, i) {
        return n.updatePublicStatus(s, o, r, i).then((c) => c(a, t));
      },
      updateSandboxSecrets(s, o, r, i) {
        return n.updateSandboxSecrets(s, o, r, i).then((c) => c(a, t));
      },
      updateSandboxState(s, o, r, i) {
        return n.updateSandboxState(s, o, r, i).then((c) => c(a, t));
      },
      validateSshAccess(s, o, r) {
        return n.validateSshAccess(s, o, r).then((i) => i(a, t));
      },
    };
  };
  R.SandboxApiFactory = vh;
  var As = class extends y.BaseAPI {
    addSandboxNodes(t, a, n, s) {
      return (0, R.SandboxApiFp)(this.configuration)
        .addSandboxNodes(t, a, n, s)
        .then((o) => o(this.axios, this.basePath));
    }
    archiveSandbox(t, a, n) {
      return (0, R.SandboxApiFp)(this.configuration)
        .archiveSandbox(t, a, n)
        .then((s) => s(this.axios, this.basePath));
    }
    createBackup(t, a, n) {
      return (0, R.SandboxApiFp)(this.configuration)
        .createBackup(t, a, n)
        .then((s) => s(this.axios, this.basePath));
    }
    createSandbox(t, a, n) {
      return (0, R.SandboxApiFp)(this.configuration)
        .createSandbox(t, a, n)
        .then((s) => s(this.axios, this.basePath));
    }
    createSandboxSnapshot(t, a, n, s) {
      return (0, R.SandboxApiFp)(this.configuration)
        .createSandboxSnapshot(t, a, n, s)
        .then((o) => o(this.axios, this.basePath));
    }
    createSshAccess(t, a, n, s) {
      return (0, R.SandboxApiFp)(this.configuration)
        .createSshAccess(t, a, n, s)
        .then((o) => o(this.axios, this.basePath));
    }
    deleteSandbox(t, a, n) {
      return (0, R.SandboxApiFp)(this.configuration)
        .deleteSandbox(t, a, n)
        .then((s) => s(this.axios, this.basePath));
    }
    expireSignedPortPreviewUrl(t, a, n, s, o) {
      return (0, R.SandboxApiFp)(this.configuration)
        .expireSignedPortPreviewUrl(t, a, n, s, o)
        .then((r) => r(this.axios, this.basePath));
    }
    forkSandbox(t, a, n, s) {
      return (0, R.SandboxApiFp)(this.configuration)
        .forkSandbox(t, a, n, s)
        .then((o) => o(this.axios, this.basePath));
    }
    getBuildLogs(t, a, n, s) {
      return (0, R.SandboxApiFp)(this.configuration)
        .getBuildLogs(t, a, n, s)
        .then((o) => o(this.axios, this.basePath));
    }
    getBuildLogsUrl(t, a, n) {
      return (0, R.SandboxApiFp)(this.configuration)
        .getBuildLogsUrl(t, a, n)
        .then((s) => s(this.axios, this.basePath));
    }
    getGangMembershipOperation(t, a, n, s) {
      return (0, R.SandboxApiFp)(this.configuration)
        .getGangMembershipOperation(t, a, n, s)
        .then((o) => o(this.axios, this.basePath));
    }
    getOrganizationBySandboxId(t, a, n) {
      return (0, R.SandboxApiFp)(this.configuration)
        .getOrganizationBySandboxId(t, a, n)
        .then((s) => s(this.axios, this.basePath));
    }
    getPortPreviewUrl(t, a, n, s) {
      return (0, R.SandboxApiFp)(this.configuration)
        .getPortPreviewUrl(t, a, n, s)
        .then((o) => o(this.axios, this.basePath));
    }
    getRegionQuotaBySandboxId(t, a, n) {
      return (0, R.SandboxApiFp)(this.configuration)
        .getRegionQuotaBySandboxId(t, a, n)
        .then((s) => s(this.axios, this.basePath));
    }
    getSandbox(t, a, n, s) {
      return (0, R.SandboxApiFp)(this.configuration)
        .getSandbox(t, a, n, s)
        .then((o) => o(this.axios, this.basePath));
    }
    getSandboxAncestors(t, a, n) {
      return (0, R.SandboxApiFp)(this.configuration)
        .getSandboxAncestors(t, a, n)
        .then((s) => s(this.axios, this.basePath));
    }
    getSandboxForks(t, a, n, s) {
      return (0, R.SandboxApiFp)(this.configuration)
        .getSandboxForks(t, a, n, s)
        .then((o) => o(this.axios, this.basePath));
    }
    getSandboxLogs(t, a, n, s, o, r, i, c, p) {
      return (0, R.SandboxApiFp)(this.configuration)
        .getSandboxLogs(t, a, n, s, o, r, i, c, p)
        .then((l) => l(this.axios, this.basePath));
    }
    getSandboxMetrics(t, a, n, s, o, r) {
      return (0, R.SandboxApiFp)(this.configuration)
        .getSandboxMetrics(t, a, n, s, o, r)
        .then((i) => i(this.axios, this.basePath));
    }
    getSandboxParent(t, a, n) {
      return (0, R.SandboxApiFp)(this.configuration)
        .getSandboxParent(t, a, n)
        .then((s) => s(this.axios, this.basePath));
    }
    getSandboxSigningKey(t, a, n) {
      return (0, R.SandboxApiFp)(this.configuration)
        .getSandboxSigningKey(t, a, n)
        .then((s) => s(this.axios, this.basePath));
    }
    getSandboxTraceSpans(t, a, n, s) {
      return (0, R.SandboxApiFp)(this.configuration)
        .getSandboxTraceSpans(t, a, n, s)
        .then((o) => o(this.axios, this.basePath));
    }
    getSandboxTraces(t, a, n, s, o, r, i) {
      return (0, R.SandboxApiFp)(this.configuration)
        .getSandboxTraces(t, a, n, s, o, r, i)
        .then((c) => c(this.axios, this.basePath));
    }
    getSandboxesForRunner(t, a, n, s) {
      return (0, R.SandboxApiFp)(this.configuration)
        .getSandboxesForRunner(t, a, n, s)
        .then((o) => o(this.axios, this.basePath));
    }
    getSignedPortPreviewUrl(t, a, n, s, o) {
      return (0, R.SandboxApiFp)(this.configuration)
        .getSignedPortPreviewUrl(t, a, n, s, o)
        .then((r) => r(this.axios, this.basePath));
    }
    getToolboxProxyUrl(t, a, n) {
      return (0, R.SandboxApiFp)(this.configuration)
        .getToolboxProxyUrl(t, a, n)
        .then((s) => s(this.axios, this.basePath));
    }
    listSandboxes(
      t,
      a,
      n,
      s,
      o,
      r,
      i,
      c,
      p,
      l,
      m,
      f,
      x,
      S,
      b,
      w,
      E,
      P,
      g,
      v,
      C,
      j,
      k,
      B,
      N,
      z,
      T,
      M,
      H,
      ie,
      J,
    ) {
      return (0, R.SandboxApiFp)(this.configuration)
        .listSandboxes(
          t,
          a,
          n,
          s,
          o,
          r,
          i,
          c,
          p,
          l,
          m,
          f,
          x,
          S,
          b,
          w,
          E,
          P,
          g,
          v,
          C,
          j,
          k,
          B,
          N,
          z,
          T,
          M,
          H,
          ie,
          J,
        )
        .then((Z) => Z(this.axios, this.basePath));
    }
    pauseSandbox(t, a, n) {
      return (0, R.SandboxApiFp)(this.configuration)
        .pauseSandbox(t, a, n)
        .then((s) => s(this.axios, this.basePath));
    }
    recoverSandbox(t, a, n, s) {
      return (0, R.SandboxApiFp)(this.configuration)
        .recoverSandbox(t, a, n, s)
        .then((o) => o(this.axios, this.basePath));
    }
    removeSandboxNodes(t, a, n, s) {
      return (0, R.SandboxApiFp)(this.configuration)
        .removeSandboxNodes(t, a, n, s)
        .then((o) => o(this.axios, this.basePath));
    }
    replaceLabels(t, a, n, s) {
      return (0, R.SandboxApiFp)(this.configuration)
        .replaceLabels(t, a, n, s)
        .then((o) => o(this.axios, this.basePath));
    }
    replaceSandboxNode(t, a, n, s, o) {
      return (0, R.SandboxApiFp)(this.configuration)
        .replaceSandboxNode(t, a, n, s, o)
        .then((r) => r(this.axios, this.basePath));
    }
    resizeSandbox(t, a, n, s) {
      return (0, R.SandboxApiFp)(this.configuration)
        .resizeSandbox(t, a, n, s)
        .then((o) => o(this.axios, this.basePath));
    }
    resolveSandboxSecrets(t, a, n) {
      return (0, R.SandboxApiFp)(this.configuration)
        .resolveSandboxSecrets(t, a, n)
        .then((s) => s(this.axios, this.basePath));
    }
    revokeSshAccess(t, a, n, s) {
      return (0, R.SandboxApiFp)(this.configuration)
        .revokeSshAccess(t, a, n, s)
        .then((o) => o(this.axios, this.basePath));
    }
    rotateSigningKey(t, a, n) {
      return (0, R.SandboxApiFp)(this.configuration)
        .rotateSigningKey(t, a, n)
        .then((s) => s(this.axios, this.basePath));
    }
    setAutoArchiveInterval(t, a, n, s) {
      return (0, R.SandboxApiFp)(this.configuration)
        .setAutoArchiveInterval(t, a, n, s)
        .then((o) => o(this.axios, this.basePath));
    }
    setAutoDeleteInterval(t, a, n, s) {
      return (0, R.SandboxApiFp)(this.configuration)
        .setAutoDeleteInterval(t, a, n, s)
        .then((o) => o(this.axios, this.basePath));
    }
    setAutoPauseInterval(t, a, n, s) {
      return (0, R.SandboxApiFp)(this.configuration)
        .setAutoPauseInterval(t, a, n, s)
        .then((o) => o(this.axios, this.basePath));
    }
    setAutostopInterval(t, a, n, s) {
      return (0, R.SandboxApiFp)(this.configuration)
        .setAutostopInterval(t, a, n, s)
        .then((o) => o(this.axios, this.basePath));
    }
    setTtl(t, a, n, s) {
      return (0, R.SandboxApiFp)(this.configuration)
        .setTtl(t, a, n, s)
        .then((o) => o(this.axios, this.basePath));
    }
    startSandbox(t, a, n) {
      return (0, R.SandboxApiFp)(this.configuration)
        .startSandbox(t, a, n)
        .then((s) => s(this.axios, this.basePath));
    }
    stopSandbox(t, a, n, s) {
      return (0, R.SandboxApiFp)(this.configuration)
        .stopSandbox(t, a, n, s)
        .then((o) => o(this.axios, this.basePath));
    }
    updateLastActivity(t, a, n, s) {
      return (0, R.SandboxApiFp)(this.configuration)
        .updateLastActivity(t, a, n, s)
        .then((o) => o(this.axios, this.basePath));
    }
    updateNetworkSettings(t, a, n, s) {
      return (0, R.SandboxApiFp)(this.configuration)
        .updateNetworkSettings(t, a, n, s)
        .then((o) => o(this.axios, this.basePath));
    }
    updatePublicStatus(t, a, n, s) {
      return (0, R.SandboxApiFp)(this.configuration)
        .updatePublicStatus(t, a, n, s)
        .then((o) => o(this.axios, this.basePath));
    }
    updateSandboxSecrets(t, a, n, s) {
      return (0, R.SandboxApiFp)(this.configuration)
        .updateSandboxSecrets(t, a, n, s)
        .then((o) => o(this.axios, this.basePath));
    }
    updateSandboxState(t, a, n, s) {
      return (0, R.SandboxApiFp)(this.configuration)
        .updateSandboxState(t, a, n, s)
        .then((o) => o(this.axios, this.basePath));
    }
    validateSshAccess(t, a, n) {
      return (0, R.SandboxApiFp)(this.configuration)
        .validateSshAccess(t, a, n)
        .then((s) => s(this.axios, this.basePath));
    }
  };
  R.SandboxApi = As;
});
var Sh = Up(Ap(), 1);
var le = class extends Error {
    operationId;
    nodeFailures;
    nodeResults;
    statusCode;
    code;
    source;
    headers;
    constructor(t, a, n, s, o) {
      (super(t),
        (this.name = new.target.name),
        (this.statusCode = a),
        (this.headers = n),
        (this.code = s),
        (this.source = o));
    }
    get errorCode() {
      return this.code;
    }
  },
  it = class extends le {},
  Tt = class extends le {},
  jt = class extends le {},
  Ye = class extends le {},
  ct = class e extends le {
    sandboxId;
    static [Symbol.hasInstance](t) {
      return this === e && t instanceof Ka
        ? !0
        : Function.prototype[Symbol.hasInstance].call(this, t);
    }
  },
  Le = class extends le {},
  Ut = class extends le {},
  ra = class extends le {},
  Ya = class extends le {},
  ia = class extends le {},
  ca = class extends le {},
  It = class extends le {},
  pa = class extends it {},
  Wa = class extends jt {},
  Ps = class extends pa {},
  Xa = class extends le {},
  Ka = class extends Xa {},
  Es = class extends ct {},
  _s = class extends le {},
  Rs = class extends Tt {},
  Ts = class extends Ye {},
  js = class extends Ye {},
  Us = class extends Le {},
  Is = class extends Le {},
  Bs = class extends Le {},
  ks = class extends Le {},
  Cs = class extends ca {},
  Fs = class extends ra {},
  Ls = class extends Ye {},
  Ns = class extends jt {},
  Ds = class extends it {},
  Vs = class extends ia {},
  qs = class extends it {},
  Ms = class extends ct {},
  zs = class extends Ye {},
  Hs = class extends Ut {},
  $s = class extends Ut {},
  Gs = class extends It {},
  Ys = class extends Le {},
  Ws = class extends It {};
for (let [e, t] of [
  ['DaytonaError', le],
  ['DaytonaBadRequestError', it],
  ['DaytonaAuthenticationError', Tt],
  ['DaytonaForbiddenError', jt],
  ['DaytonaNotFoundError', Ye],
  ['DaytonaTimeoutError', ct],
  ['DaytonaConflictError', Le],
  ['DaytonaGoneError', Ut],
  ['DaytonaUnprocessableEntityError', ra],
  ['DaytonaRateLimitError', Ya],
  ['DaytonaInternalServerError', ia],
  ['DaytonaBadGatewayError', ca],
  ['DaytonaServiceUnavailableError', It],
  ['DaytonaValidationError', pa],
  ['DaytonaAuthorizationError', Wa],
  ['DaytonaInvalidArgumentError', Ps],
  ['DaytonaConnectionError', Xa],
  ['DaytonaConnectionTimeoutError', Ka],
  ['DaytonaQueueTimeoutError', Es],
  ['DaytonaSpotEvictedError', _s],
  ['DaytonaGitAuthFailedError', Rs],
  ['DaytonaGitRepoNotFoundError', Ts],
  ['DaytonaGitBranchNotFoundError', js],
  ['DaytonaGitBranchExistsError', Us],
  ['DaytonaGitPushRejectedError', Is],
  ['DaytonaGitDirtyWorktreeError', Bs],
  ['DaytonaGitMergeConflictError', ks],
  ['DaytonaGitTransportFailedError', Cs],
  ['DaytonaGitRemoteRejectedError', Fs],
  ['DaytonaFileNotFoundError', Ls],
  ['DaytonaFileAccessDeniedError', Ns],
  ['DaytonaInvalidFilePathError', Ds],
  ['DaytonaFileReadFailedError', Vs],
  ['DaytonaLspServerNotInitializedError', qs],
  ['DaytonaProcessExecutionTimeoutError', Ms],
  ['DaytonaProcessNotFoundError', zs],
  ['DaytonaSessionEndedError', Hs],
  ['DaytonaCommandAlreadyCompletedError', $s],
  ['DaytonaA11yUnavailableError', Gs],
  ['DaytonaRecordingStillActiveError', Ys],
  ['DaytonaRecordingFfmpegNotFoundError', Ws],
])
  Object.defineProperty(t, 'name', { value: e, configurable: !0 });
var gh = {
  400: pa,
  401: Tt,
  403: Wa,
  404: Ye,
  408: ct,
  409: Le,
  410: Ut,
  422: ra,
  429: Ya,
  500: ia,
  502: ca,
  503: It,
  504: ct,
};
function yh(e) {
  return e === void 0 ? le : gh[e] || le;
}
var export_SandboxApi = Sh.SandboxApi;
export {
  Tt as DaytonaAuthenticationError,
  it as DaytonaBadRequestError,
  Le as DaytonaConflictError,
  jt as DaytonaForbiddenError,
  export_SandboxApi as SandboxApi,
  yh as errorClassFromStatusCode,
};
/*! Bundled license information:

mime-db/index.js:
  (*!
   * mime-db
   * Copyright(c) 2014 Jonathan Ong
   * Copyright(c) 2015-2022 Douglas Christopher Wilson
   * MIT Licensed
   *)

mime-types/index.js:
  (*!
   * mime-types
   * Copyright(c) 2014 Jonathan Ong
   * Copyright(c) 2015 Douglas Christopher Wilson
   * MIT Licensed
   *)

axios/dist/node/axios.cjs:
  (*! Axios v1.23.0 Copyright (c) 2026 Matt Zabriskie and contributors *)
*/
