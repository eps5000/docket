var Ku = Object.defineProperty;
var Vu = (e, t) => {
  for (var n in t) Ku(e, n, { get: t[n], enumerable: !0 });
};
var Po = '$/cancel_request';
function Zo(e, t, n) {
  return e !== 'session/close' && e !== 'session/delete'
    ? t
    : t.catch((r) => {
        if (r instanceof A && r.code === -32002) return n();
        throw r;
      });
}
function Gu(e) {
  return mn(e) && 'id' in e && typeof e.method == 'string' && zn(e.id);
}
function Wu(e) {
  if (!mn(e) || 'method' in e || !('id' in e) || !zn(e.id)) return !1;
  let t = Object.hasOwn(e, 'result'),
    n = Object.hasOwn(e, 'error');
  return t === n ? !1 : !n || el(e.error);
}
function Xu(e) {
  return mn(e) && !('id' in e) && typeof e.method == 'string';
}
function ge(e) {
  return typeof e == 'object' && e !== null;
}
function mn(e) {
  return ge(e) && e.jsonrpc === '2.0';
}
function zn(e) {
  return e === null || typeof e == 'string' || (typeof e == 'number' && Number.isFinite(e));
}
function Yu(e) {
  return ge(e) && !('method' in e) && ('id' in e || 'result' in e || 'error' in e);
}
function Qu(e) {
  if (!(!ge(e) || !zn(e.requestId))) return e.requestId;
}
function el(e) {
  return (
    ge(e) && typeof e.code == 'number' && Number.isInteger(e.code) && typeof e.message == 'string'
  );
}
var H = {
    yes() {
      return { handled: !0 };
    },
    no(e, t = !1) {
      return { handled: !1, message: e, retry: t };
    },
  },
  ht,
  pn = [];
function tl() {
  let { port1: e, port2: t } = new MessageChannel(),
    n = { sender: t, receiver: e };
  return (
    (e.onmessage = () => {
      (pn.shift()?.(),
        !(pn.length > 0) &&
          (n.receiver.unref ? n.receiver.unref() : (n.receiver.close(), (ht = void 0))));
    }),
    n
  );
}
function Oo() {
  return new Promise((e) => {
    if (typeof MessageChannel != 'function') {
      typeof setImmediate == 'function' ? setImmediate(e) : setTimeout(e, 0);
      return;
    }
    ((ht ??= tl()), pn.push(e) === 1 && ht.receiver.ref?.(), ht.sender.postMessage(void 0));
  });
}
function mt(e) {
  let t = Promise.reject(e);
  return (t.catch(() => {}), t);
}
function nl(e) {
  if (
    e instanceof Error ||
    (typeof e == 'object' && e != null && 'message' in e && typeof e.message == 'string')
  )
    return e.message;
}
function rl(e) {
  return (
    typeof e == 'object' &&
    e !== null &&
    'name' in e &&
    e.name === 'ZodError' &&
    'issues' in e &&
    Array.isArray(e.issues) &&
    'format' in e &&
    typeof e.format == 'function'
  );
}
function Io(e) {
  return Array.isArray(e)
    ? { type: 'array' }
    : ge(e)
      ? { type: 'object', keys: Object.keys(e) }
      : { type: e === null ? 'null' : typeof e };
}
function Ro(e) {
  if (e instanceof A) return e.toResult();
  if (rl(e)) return A.invalidParams(e.format()).toResult();
  let t = nl(e);
  try {
    return A.internalError(t ? JSON.parse(t) : {}).toResult();
  } catch {
    return A.internalError({ details: t }).toResult();
  }
}
function Co(e) {
  return e instanceof A && e.code === -32800 ? e : A.requestCancelled(e);
}
function ol(e, t) {
  let n = il(e, t);
  return n ? n.toResult() : Ro(e);
}
function il(e, t) {
  if (!(!t.aborted || !sl(e))) return Co(t.reason);
}
function sl(e) {
  if (typeof e != 'object' || e === null) return !1;
  let t = e;
  return t.name === 'AbortError' || t.code === 'ABORT_ERR';
}
var He = class {
    id;
    sendResult;
    signal;
    finishRequest;
    didRespond = !1;
    constructor(t, n, r = new AbortController().signal, o) {
      ((this.id = t), (this.sendResult = n), (this.signal = r), (this.finishRequest = o));
    }
    get responded() {
      return this.didRespond;
    }
    respond(t) {
      return this.respondWithResult({ result: t ?? null });
    }
    respondWithError(t) {
      let n = t instanceof A ? t.toErrorResponse() : t;
      return this.respondWithResult({ error: n });
    }
    respondWithResult(t) {
      return this.didRespond
        ? mt(new Error('JSON-RPC request already responded'))
        : ((this.didRespond = !0),
          this.sendResult(t).finally(() => {
            this.finishRequest?.();
          }));
    }
  },
  cl = new WeakSet();
var Ie = class {
    disposeHandler;
    active = !0;
    constructor(t) {
      this.disposeHandler = t;
    }
    dispose() {
      this.active && ((this.active = !1), this.disposeHandler());
    }
    [Symbol.dispose]() {
      this.dispose();
    }
    runIndefinitely() {
      return this;
    }
  },
  fn = class {
    connection;
    constructor(t) {
      this.connection = t;
    }
    sendRequest(t, n, r, o) {
      return this.connection.sendRequest(t, n, r, o);
    }
    sendNotification(t, n) {
      return this.connection.sendNotification(t, n);
    }
    sendCancelRequest(t) {
      return this.connection.sendCancelRequest(t);
    }
    addDynamicHandler(t) {
      return this.connection.addDynamicHandler(t);
    }
    get signal() {
      return this.connection.signal;
    }
    get closed() {
      return this.connection.closed;
    }
  },
  Ze = class {
    pendingResponses = new Map();
    incomingRequests = new Map();
    nextRequestId = 0;
    staticHandlers = [];
    dynamicHandlers = new Set();
    fallbackHandlers = [];
    stream;
    writeQueue = Promise.resolve();
    abortController = new AbortController();
    closedPromise;
    retryQueue = [];
    context = new fn(this);
    receiveReader;
    closedLocally = !1;
    constructor(t, n, r, o) {
      if (typeof t == 'function') {
        let d = t,
          p = n,
          f = r;
        this.initialize(f, [...(o?.handlers ?? []), this.legacyHandler(d, p)], o);
        return;
      }
      let i = t,
        s = n,
        u = r;
      this.initialize(i, [...(u?.handlers ?? []), ...s], u);
    }
    static builder() {
      return new hn();
    }
    runUntil(t) {
      let n = !1,
        r = Promise.resolve()
          .then(() => t(this.context))
          .finally(() => {
            n = !0;
          }),
        o = this.closed.then(() => {
          if (n) return new Promise(() => {});
          throw this.closedReason();
        });
      return Promise.race([r, o]).finally(() => {
        ((n = !0), this.close());
      });
    }
    addDynamicHandler(t) {
      if ((this.dynamicHandlers.add(t), this.retryQueue.length > 0))
        for (let n of this.retryQueue.splice(0))
          this.processIncomingMessage(n).catch((r) => this.shutdown(r));
      return new Ie(() => {
        this.dynamicHandlers.delete(t);
      });
    }
    get signal() {
      return this.abortController.signal;
    }
    get closed() {
      return this.closedPromise;
    }
    getContext() {
      return this.context;
    }
    sendRequest(t, n, r, o = {}) {
      if (this.abortController.signal.aborted) return mt(this.closedReason());
      let i = this.prepareRequest(t, n, r, o);
      return (
        this.sendMessage(i.message).catch(() => {}),
        o.cancellationSignal?.aborted && i.cancel(),
        i.response
      );
    }
    sendCancelRequest(t) {
      return this.sendNotification(Po, { requestId: t });
    }
    sendNotification(t, n) {
      return this.abortController.signal.aborted
        ? mt(this.closedReason())
        : this.sendMessage({ jsonrpc: '2.0', method: t, params: n });
    }
    prepareRequest(t, n, r, o = {}) {
      let i = this.nextRequestId++,
        s = () => {},
        u = new Promise((d, p) => {
          let f = {
            resolve: (_) => {
              try {
                d(r ? r(_) : _);
              } catch (x) {
                p(x);
              }
            },
            reject: p,
          };
          ((s = () => {
            f.cancellationSent ||
              ((f.cancellationSent = !0),
              f.cleanup?.(),
              this.sendCancelRequest(i).catch(() => {}),
              o.stopWaitingOnCancel && ((f.abandoned = !0), p(Co(o.cancellationSignal?.reason))));
          }),
            o.cancellationSignal?.addEventListener('abort', s, { once: !0 }),
            (f.cleanup = () => {
              o.cancellationSignal?.removeEventListener('abort', s);
            }),
            this.pendingResponses.set(i, f));
        });
      return (
        u.catch(() => {}),
        { message: { jsonrpc: '2.0', id: i, method: t, params: n }, response: u, cancel: () => s() }
      );
    }
    close(t) {
      this.abortController.signal.aborted || ((this.closedLocally = !0), this.shutdown(t));
    }
    closeFromPeer(t) {
      this.shutdown(t);
    }
    shutdown(t) {
      if (this.abortController.signal.aborted) return;
      let n = t ?? new Error('ACP connection closed');
      this.abortController.abort(n);
      for (let r of this.pendingResponses.values()) (r.cleanup?.(), r.reject(n));
      this.pendingResponses.clear();
      for (let r of this.incomingRequests.values()) r.abort(n);
      (this.incomingRequests.clear(), this.receiveReader?.cancel(n).catch(() => {}));
    }
    initialize(t, n, r) {
      ((this.stream = t),
        (this.staticHandlers = n),
        (this.fallbackHandlers = [...(r?.fallbackHandlers ?? [])]),
        (this.closedPromise = new Promise((o) => {
          this.abortController.signal.addEventListener('abort', () => o());
        })),
        Oo(),
        this.receive());
    }
    legacyHandler(t, n) {
      return {
        handleMessage: async (r, o) => {
          if (r.kind === 'request') {
            let i = await t(r.method, r.params, o);
            await r.responder.respond(i);
          } else await n(r.method, r.params, o);
          return H.yes();
        },
      };
    }
    async receive() {
      let t;
      try {
        let n = this.stream.readable.getReader();
        this.receiveReader = n;
        try {
          for (; !this.abortController.signal.aborted;) {
            let { value: r, done: o } = await n.read();
            if (this.abortController.signal.aborted || o) break;
            (this.receiveUnvalidatedMessage(r), await Oo());
          }
        } finally {
          (this.receiveReader === n && (this.receiveReader = void 0), n.releaseLock());
        }
      } catch (n) {
        t = n;
      } finally {
        this.shutdown(t);
      }
    }
    receiveUnvalidatedMessage(t) {
      if (Array.isArray(t)) {
        this.sendMessage(Re(A.invalidRequest(void 0, 'JSON-RPC batches are not supported'))).catch(
          () => {},
        );
        return;
      }
      if (!Gu(t) && !Xu(t) && !Yu(t)) {
        this.sendMessage(Re(A.invalidRequest(t))).catch(() => {});
        return;
      }
      this.receiveMessage(t);
    }
    receiveMessage(t) {
      return this.abortController.signal.aborted
        ? Promise.resolve()
        : ge(t)
          ? 'method' in t
            ? ('id' in t || this.handleProtocolNotification(t),
              this.processIncomingMessage(this.toIncomingMessage(t)).catch((n) => this.shutdown(n)))
            : ('id' in t ? this.handleResponse(t) : console.error('Invalid message', Io(t)),
              Promise.resolve())
          : (console.error('Invalid message', Io(t)), Promise.resolve());
    }
    dispatchStopped(t) {
      return this.abortController.signal.aborted && (this.closedLocally || t.kind === 'request');
    }
    async processIncomingMessage(t) {
      if (this.dispatchStopped(t)) return;
      let n = t,
        r = !1;
      try {
        for (let o of [
          ...this.staticHandlers,
          ...this.dynamicHandlers.values(),
          ...this.fallbackHandlers,
        ]) {
          if (this.dispatchStopped(n)) return;
          let i = (await o.handleMessage(n, this.context)) ?? { handled: !0 };
          if (i.handled) return;
          ((n = i.message ?? n), (r = r || !!i.retry));
        }
        r
          ? this.retryQueue.push(n)
          : n.kind === 'request' &&
            (await n.responder.respondWithError(A.methodNotFound(n.method)));
      } catch (o) {
        if (this.dispatchStopped(n)) return;
        if (n.kind === 'request' && !n.responder.responded)
          await n.responder.respondWithResult(ol(o, n.responder.signal));
        else {
          let i = Ro(o);
          'error' in i &&
            console.error('Error handling notification', {
              method: t.method,
              code: i.error.code,
              message: i.error.message,
            });
        }
      }
    }
    toIncomingMessage(t) {
      if ('id' in t) {
        let n = new AbortController();
        this.incomingRequests.set(t.id, n);
        let r = () => {
            this.incomingRequests.get(t.id) === n && this.incomingRequests.delete(t.id);
          },
          o = new He(
            t.id,
            (i) => {
              let s = { jsonrpc: '2.0', id: cl.has(o) ? null : t.id, ...i };
              return this.sendMessage(s);
            },
            n.signal,
            r,
          );
        return {
          kind: 'request',
          method: t.method,
          params: t.params,
          raw: t,
          signal: n.signal,
          responder: o,
        };
      }
      return { kind: 'notification', method: t.method, params: t.params, raw: t };
    }
    handleResponse(t) {
      let n = this.pendingResponses.get(t.id);
      if (n) {
        if ((this.pendingResponses.delete(t.id), n.cleanup?.(), n.abandoned)) return;
        if (!Wu(t)) n.reject(A.invalidRequest(t));
        else if ('result' in t) n.resolve(t.result);
        else {
          let { code: r, message: o, data: i } = t.error;
          n.reject(new A(r, o, i));
        }
      } else console.error('Got response to unknown request', t.id);
    }
    handleProtocolNotification(t) {
      if (t.method !== Po) return;
      let n = Qu(t.params);
      if (n === void 0) return;
      let r = this.incomingRequests.get(n);
      !r || r.signal.aborted || r.abort(A.requestCancelled({ requestId: n }));
    }
    closedReason() {
      return this.abortController.signal.reason ?? new Error('ACP connection closed');
    }
    async sendMessage(t) {
      return this.abortController.signal.aborted
        ? mt(this.closedReason())
        : ((this.writeQueue = this.writeQueue
            .then(async () => {
              if (this.abortController.signal.aborted) throw this.closedReason();
              let n = this.stream.writable.getWriter();
              try {
                await n.write(t);
              } finally {
                n.releaseLock();
              }
            })
            .catch((n) => {
              throw (this.shutdown(n), n);
            })),
          this.writeQueue);
    }
  },
  hn = class {
    handlers = [];
    fallbackHandlers = [];
    connectionName;
    name(t) {
      return ((this.connectionName = t), this);
    }
    withHandler(t) {
      return (this.handlers.push(t), this);
    }
    withFallbackHandler(t) {
      return (this.fallbackHandlers.push(t), this);
    }
    onReceiveMessage(t) {
      return this.withHandler({
        handleMessage: async (n, r) => (await t(n, r)) ?? H.no(n),
        describe: () => this.connectionName ?? 'onReceiveMessage',
      });
    }
    onReceiveRequest(t, n, r) {
      return this.withHandler({
        handleMessage: async (o, i) => {
          if (o.kind !== 'request' || o.method !== t) return H.no(o);
          let s = n(o.params);
          return (await r(s, o.responder, i)) ?? H.yes();
        },
        describe: () => `${this.connectionName ?? 'request'}:${t}`,
      });
    }
    onReceiveNotification(t, n, r) {
      return this.withHandler({
        handleMessage: async (o, i) => {
          if (o.kind !== 'notification' || o.method !== t) return H.no(o);
          let s = n(o.params);
          return (await r(s, i)) ?? H.yes();
        },
        describe: () => `${this.connectionName ?? 'notification'}:${t}`,
      });
    }
    connect(t, n) {
      return new Ze(t, this.handlers, {
        ...n,
        fallbackHandlers: [...(n?.fallbackHandlers ?? []), ...this.fallbackHandlers],
      });
    }
    connectWith(t, n, r) {
      return this.connect(t, r).runUntil(n);
    }
  },
  A = class e extends Error {
    code;
    data;
    constructor(t, n, r) {
      (super(n), (this.code = t), (this.name = 'RequestError'), (this.data = r));
    }
    static parseError(t, n) {
      return new e(-32700, `Parse error${n ? `: ${n}` : ''}`, t);
    }
    static invalidRequest(t, n) {
      return new e(-32600, `Invalid request${n ? `: ${n}` : ''}`, t);
    }
    static methodNotFound(t) {
      return new e(-32601, `"Method not found": ${t}`, { method: t });
    }
    static invalidParams(t, n) {
      return new e(-32602, `Invalid params${n ? `: ${n}` : ''}`, t);
    }
    static internalError(t, n) {
      return new e(-32603, `Internal error${n ? `: ${n}` : ''}`, t);
    }
    static requestCancelled(t, n) {
      return new e(-32800, `Request cancelled${n ? `: ${n}` : ''}`, t);
    }
    static authRequired(t, n) {
      return new e(-32e3, `Authentication required${n ? `: ${n}` : ''}`, t);
    }
    static resourceNotFound(t) {
      return new e(-32002, `Resource not found${t ? `: ${t}` : ''}`, t && { uri: t });
    }
    static sessionNotFound(t) {
      return new e(-32002, 'Resource not found', { sessionId: t });
    }
    static unsupportedProtocolVersion(t, n) {
      return new e(-32022, 'Unsupported protocol version', { requested: t, supported: [...n] });
    }
    toResult() {
      return { error: { code: this.code, message: this.message, data: this.data } };
    }
    toErrorResponse() {
      return { code: this.code, message: this.message, data: this.data };
    }
  };
function Re(e) {
  return { jsonrpc: '2.0', id: null, error: e.toErrorResponse() };
}
var Be = class extends Error {
  maxMessageBytes;
  constructor(t) {
    (super(`Incoming ACP data exceeds the configured ${t} byte limit`),
      (this.maxMessageBytes = t),
      (this.name = 'MessageTooLargeError'));
  }
};
function Je(e) {
  let t = e ?? 33554432;
  if (!Number.isSafeInteger(t) || t <= 0)
    throw new RangeError('maxMessageBytes must be a positive safe integer');
  return t;
}
var zt = class {
  #e = new Uint8Array(0);
  #t = 0;
  #n;
  constructor(t) {
    this.#n = Je(t);
  }
  get byteLength() {
    return this.#t;
  }
  get lastByte() {
    return this.#e[this.#t - 1];
  }
  #r(t) {
    if (t > this.#n - this.#t) throw (this.clear(), new Be(this.#n));
  }
  append(t) {
    this.#r(t.byteLength);
    let n = this.#t + t.byteLength;
    if (n > this.#e.byteLength) {
      let r = Math.min(this.#n, Math.max(n, this.#e.byteLength * 2, 1024)),
        o = new Uint8Array(r);
      (o.set(this.#e.subarray(0, this.#t)), (this.#e = o));
    }
    (this.#e.set(t, this.#t), (this.#t = n));
  }
  take() {
    let t = this.#e.subarray(0, this.#t);
    return (this.clear(), t);
  }
  clear() {
    ((this.#e = new Uint8Array(0)), (this.#t = 0));
  }
};
var Ke = 10,
  gt = 13,
  _t = class {
    #e;
    #t;
    #n;
    #r = !1;
    constructor(t, { splitOnCarriageReturn: n = !1 } = {}) {
      ((this.#t = Je(t)),
        (this.#e = new zt(Math.min(Number.MAX_SAFE_INTEGER, this.#t + 1))),
        (this.#n = n));
    }
    *push(t) {
      let n = 0;
      this.#r && t.byteLength > 0 && ((this.#r = !1), t[0] === Ke && (n = 1));
      let r = t.indexOf(Ke, n),
        o = this.#n ? t.indexOf(gt, n) : -1;
      for (; r !== -1 || o !== -1;)
        o === -1 || (r !== -1 && r < o)
          ? (yield this.#o(t.subarray(n, r)), (n = r + 1), (r = t.indexOf(Ke, n)))
          : (yield this.#o(t.subarray(n, o)),
            (n = o + 1),
            n === t.byteLength ? (this.#r = !0) : t[n] === Ke && (n++, (r = t.indexOf(Ke, n))),
            (o = t.indexOf(gt, n)));
      if (n < t.byteLength) {
        let i = t.subarray(n);
        (this.#i(i), this.#e.append(i));
      }
    }
    flush() {
      if (((this.#r = !1), this.#e.byteLength !== 0)) return gn(this.#e.take());
    }
    clear() {
      ((this.#r = !1), this.#e.clear());
    }
    #o(t) {
      return (
        this.#i(t),
        this.#e.byteLength === 0 ? gn(t) : (this.#e.append(t), gn(this.#e.take()))
      );
    }
    #i(t) {
      let n = t.byteLength > 0 ? t[t.byteLength - 1] : this.#e.lastByte;
      if (this.#e.byteLength + t.byteLength - (n === gt ? 1 : 0) > this.#t)
        throw (this.clear(), new Be(this.#t));
    }
  };
function gn(e) {
  return e[e.byteLength - 1] === gt ? e.subarray(0, -1) : e;
}
function al() {
  let e;
  return {
    fail(t, n) {
      e || ((t.desiredSize ?? 1) > 0 ? t.error(n) : (e = { error: n }));
    },
    pull(t) {
      e && t.error(e.error);
    },
  };
}
function To(e, t, n = {}) {
  let r = Je(n.maxMessageBytes),
    o = new TextEncoder(),
    i = new TextDecoder(),
    s = !1,
    u,
    d = Promise.resolve(),
    p = al(),
    f = (b) => {
      let y =
          JSON.stringify(b) +
          `
`,
        v = d.then(async () => {
          let w = e.getWriter();
          try {
            await w.write(o.encode(y));
          } finally {
            w.releaseLock();
          }
        });
      return ((d = v.catch(() => {})), v);
    },
    _ = new ReadableStream({
      async start(b) {
        let y = new _t(r),
          v = async (E) => {
            let F = i.decode(E).trim();
            if (!F) return;
            let X;
            try {
              X = JSON.parse(F);
            } catch {
              await f(Re(A.parseError()));
              return;
            }
            Array.isArray(X)
              ? await f(Re(A.invalidRequest(void 0, 'JSON-RPC batches are not supported')))
              : ge(X)
                ? b.enqueue(X)
                : await f(Re(A.invalidRequest(X)));
          },
          w = t.getReader();
        u = w;
        try {
          for (;;) {
            let { value: F, done: X } = await w.read();
            if (s) return;
            if (X) break;
            if (F) {
              for (let Se of y.push(F)) if ((await v(Se), s)) return;
            }
          }
          if (s) return;
          let E = y.flush();
          E && (await v(E));
        } catch (E) {
          if (s) return;
          (p.fail(b, E), w.cancel(E).catch(() => {}));
          return;
        } finally {
          (y.clear(), u === w && (u = void 0), w.releaseLock());
        }
        s || b.close();
      },
      pull(b) {
        p.pull(b);
      },
      cancel(b) {
        return ((s = !0), u?.cancel(b));
      },
    }),
    x = new WritableStream({
      write(b) {
        return f(b);
      },
    });
  return { readable: _, writable: x };
}
var P = {
    initialize: 'initialize',
    authenticate: 'authenticate',
    session_new: 'session/new',
    session_load: 'session/load',
    session_set_mode: 'session/set_mode',
    session_set_config_option: 'session/set_config_option',
    session_prompt: 'session/prompt',
    session_cancel: 'session/cancel',
    session_list: 'session/list',
    session_delete: 'session/delete',
    session_set_title: 'session/set_title',
    session_resume: 'session/resume',
    session_close: 'session/close',
    logout: 'logout',
    auth_status: 'auth/status',
  },
  O = {
    session_request_permission: 'session/request_permission',
    session_update: 'session/update',
    fs_write_text_file: 'fs/write_text_file',
    fs_read_text_file: 'fs/read_text_file',
    terminal_create: 'terminal/create',
    terminal_output: 'terminal/output',
    terminal_release: 'terminal/release',
    terminal_wait_for_exit: 'terminal/wait_for_exit',
    terminal_kill: 'terminal/kill',
    elicitation_create: 'elicitation/create',
    elicitation_complete: 'elicitation/complete',
    auth_status_update: 'auth/status_update',
  },
  _n = { cancel_request: '$/cancel_request' },
  jo = 1;
var $ = {};
Vu($, {
  BIGINT_FORMAT_RANGES: () => wt,
  CONSTANT_CATCH: () => Vo,
  Class: () => yn,
  NUMBER_FORMAT_RANGES: () => Xe,
  aborted: () => oe,
  allowsEval: () => $n,
  assert: () => fl,
  assertEqual: () => ul,
  assertIs: () => dl,
  assertNever: () => pl,
  assertNotEqual: () => ll,
  assignProp: () => Q,
  attachSchema: () => Ye,
  base64ToUint8Array: () => Jo,
  base64urlToUint8Array: () => Rl,
  cached: () => Ve,
  captureStackTrace: () => xt,
  cleanEnum: () => Zl,
  cleanRegex: () => Ge,
  clone: () => ee,
  cloneDef: () => zl,
  codePointLength: () => Qe,
  constantCatch: () => Go,
  createTransparentProxy: () => wl,
  defineLazy: () => Do,
  defineLazyInternal: () => I,
  derived: () => Al,
  esc: () => kn,
  escapeRegex: () => pe,
  explicitlyAborted: () => On,
  extend: () => Sl,
  finalizeIssue: () => ie,
  floatSafeRemainder: () => vn,
  getElementAtPath: () => gl,
  getEnumValues: () => je,
  getLengthableOrigin: () => et,
  getParsedType: () => yl,
  getSizableOrigin: () => Bo,
  hexToUint8Array: () => Tl,
  hide: () => St,
  installLazyProp: () => Ll,
  isObject: () => Te,
  isPlainObject: () => xe,
  issue: () => Ne,
  joinValues: () => bt,
  jsonStringifyReplacer: () => Ae,
  members: () => Zn,
  merge: () => El,
  mergeDefs: () => de,
  normalizeParams: () => k,
  nullish: () => wn,
  numKeys: () => xl,
  objectClone: () => hl,
  omit: () => kl,
  optionalKeys: () => Pn,
  own: () => be,
  parsedType: () => In,
  partial: () => Pl,
  pick: () => vl,
  prefixIssues: () => fe,
  primitiveTypes: () => Fo,
  promiseAllObject: () => _l,
  propertyKeyTypes: () => En,
  randomString: () => bl,
  rawShape: () => We,
  required: () => Ol,
  safeExtend: () => $l,
  shallowClone: () => qo,
  sizeCaps: () => kt,
  slugify: () => Sn,
  stringifyPrimitive: () => yt,
  toZod: () => Mo,
  uint8ArrayToBase64: () => Ko,
  uint8ArrayToBase64url: () => Cl,
  uint8ArrayToHex: () => jl,
  unwrapMessage: () => Ce,
});
function ul(e) {
  return e;
}
function ll(e) {
  return e;
}
function Mo() {
  return (e) => e;
}
function dl(e) {}
function pl(e) {
  throw new Error('Unexpected value in exhaustive check');
}
function fl(e) {}
function je(e) {
  let t = Object.values(e).filter((r) => typeof r == 'number');
  return Object.entries(e)
    .filter(([r, o]) => t.indexOf(+r) === -1)
    .map(([r, o]) => o);
}
function bt(e, t = '|') {
  return e.map((n) => yt(n)).join(t);
}
function Ae(e, t) {
  return typeof t == 'bigint' ? t.toString() : t;
}
var xn = class {
  constructor(t) {
    ((this._getter = t), (this._value = void 0));
  }
  get value() {
    let t = this._getter;
    return (t !== void 0 && ((this._value = t()), (this._getter = void 0)), this._value);
  }
};
function Ve(e) {
  return new xn(e);
}
function wn(e) {
  return e == null;
}
function Ge(e) {
  let t = e.startsWith('^') ? 1 : 0,
    n = e.endsWith('$') ? e.length - 1 : e.length;
  return e.slice(t, n);
}
function vn(e, t) {
  let n = e / t,
    r = Math.round(n),
    o = 4 * Number.EPSILON * Math.max(Math.abs(n), 1);
  return Math.abs(n - r) < o ? 0 : n - r;
}
var No = Symbol('evaluating');
function Do(e, t, n) {
  let r;
  Object.defineProperty(e, t, {
    get() {
      if (r !== No) return (r === void 0 && ((r = No), (r = n())), r);
    },
    set(o) {
      Object.defineProperty(e, t, { value: o });
    },
    configurable: !0,
  });
}
function hl(e) {
  return Object.create(Object.getPrototypeOf(e), Object.getOwnPropertyDescriptors(e));
}
function Q(e, t, n) {
  Object.defineProperty(e, t, { value: n, writable: !0, enumerable: !0, configurable: !0 });
}
function We(e) {
  let t = Object.getOwnPropertyDescriptor(e, 'shape');
  return t?.get ? t.get.raw : t?.value;
}
function le(e) {
  return We(e._zod.def) ?? e._zod.def.shape;
}
function Lo(e, t, n) {
  Object.defineProperty(e, t, {
    get() {
      let r = n();
      return (Q(this, t, r), r);
    },
    enumerable: !0,
    configurable: !0,
  });
}
function Uo(e, t, n) {
  t in e ? Q(e, t, n) : (e[t] = n);
}
function $e(e, t, n, r) {
  let o = le(t);
  for (let i of n) {
    let s = Object.getOwnPropertyDescriptor(o, i);
    s.enumerable &&
      (s.get
        ? Lo(e, i, () => {
            let u = t._zod.def.shape[i];
            return r ? r(u, i) : u;
          })
        : Uo(e, i, r ? r(s.value, i) : s.value));
  }
}
function ml(e, t) {
  for (let n of Reflect.ownKeys(t)) {
    let r = Object.getOwnPropertyDescriptor(t, n);
    r.enumerable && (r.get ? Lo(e, n, () => t[n]) : Uo(e, n, r.value));
  }
}
function de(...e) {
  let t = {};
  for (let n of e) {
    let r = Object.getOwnPropertyDescriptors(n);
    Object.assign(t, r);
  }
  return Object.defineProperties({}, t);
}
function zl(e) {
  return de(e._zod.def);
}
function gl(e, t) {
  return t ? t.reduce((n, r) => n?.[r], e) : e;
}
function _l(e) {
  let t = Object.keys(e),
    n = t.map((r) => e[r]);
  return Promise.all(n).then((r) => {
    let o = {};
    for (let i = 0; i < t.length; i++) o[t[i]] = r[i];
    return o;
  });
}
function bl(e = 10) {
  let t = 'abcdefghijklmnopqrstuvwxyz',
    n = '';
  for (let r = 0; r < e; r++) n += t[Math.floor(Math.random() * t.length)];
  return n;
}
function kn(e) {
  return JSON.stringify(e);
}
function Sn(e) {
  return e
    .toLowerCase()
    .trim()
    .replace(/[^\w\s-]/g, '')
    .replace(/[\s_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
}
var xt = 'captureStackTrace' in Error ? Error.captureStackTrace : (...e) => {};
function Te(e) {
  return typeof e == 'object' && e !== null && !Array.isArray(e);
}
var $n = Ve(() => {
  if (G.jitless || (typeof navigator < 'u' && navigator?.userAgent?.includes('Cloudflare')))
    return !1;
  try {
    let e = Function;
    return (new e(''), !0);
  } catch {
    return !1;
  }
});
function xe(e) {
  if (Te(e) === !1) return !1;
  let t = e.constructor;
  if (t === void 0 || typeof t != 'function') return !0;
  let n = t.prototype;
  return !(Te(n) === !1 || Object.prototype.hasOwnProperty.call(n, 'isPrototypeOf') === !1);
}
function qo(e) {
  return xe(e)
    ? { ...e }
    : Array.isArray(e)
      ? [...e]
      : e instanceof Map
        ? new Map(e)
        : e instanceof Set
          ? new Set(e)
          : e;
}
function xl(e) {
  let t = 0;
  for (let n in e) Object.prototype.hasOwnProperty.call(e, n) && t++;
  return t;
}
var yl = (e) => {
    let t = typeof e;
    switch (t) {
      case 'undefined':
        return 'undefined';
      case 'string':
        return 'string';
      case 'number':
        return Number.isNaN(e) ? 'nan' : 'number';
      case 'boolean':
        return 'boolean';
      case 'function':
        return 'function';
      case 'bigint':
        return 'bigint';
      case 'symbol':
        return 'symbol';
      case 'object':
        return Array.isArray(e)
          ? 'array'
          : e === null
            ? 'null'
            : e.then && typeof e.then == 'function' && e.catch && typeof e.catch == 'function'
              ? 'promise'
              : typeof Map < 'u' && e instanceof Map
                ? 'map'
                : typeof Set < 'u' && e instanceof Set
                  ? 'set'
                  : typeof Date < 'u' && e instanceof Date
                    ? 'date'
                    : typeof File < 'u' && e instanceof File
                      ? 'file'
                      : 'object';
      default:
        throw new Error(`Unknown data type: ${t}`);
    }
  },
  En = new Set(['string', 'number', 'symbol']),
  Fo = new Set(['string', 'number', 'bigint', 'boolean', 'symbol', 'undefined']);
function pe(e) {
  return e.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
function ee(e, t, n) {
  let r = new e._zod.constr(t ?? e._zod.def);
  return ((!t || n?.parent) && (r._zod.parent = e), r);
}
function k(e) {
  let t = e;
  if (!t) return {};
  if (typeof t == 'string') return { error: () => t };
  if (t?.message !== void 0) {
    if (t?.error !== void 0) throw new Error('Cannot specify both `message` and `error` params');
    t.error = t.message;
  }
  return (delete t.message, typeof t.error == 'string' ? { ...t, error: () => t.error } : t);
}
function wl(e) {
  let t;
  return new Proxy(
    {},
    {
      get(n, r, o) {
        return (t ?? (t = e()), Reflect.get(t, r, o));
      },
      set(n, r, o, i) {
        return (t ?? (t = e()), Reflect.set(t, r, o, i));
      },
      has(n, r) {
        return (t ?? (t = e()), Reflect.has(t, r));
      },
      deleteProperty(n, r) {
        return (t ?? (t = e()), Reflect.deleteProperty(t, r));
      },
      ownKeys(n) {
        return (t ?? (t = e()), Reflect.ownKeys(t));
      },
      getOwnPropertyDescriptor(n, r) {
        return (t ?? (t = e()), Reflect.getOwnPropertyDescriptor(t, r));
      },
      defineProperty(n, r, o) {
        return (t ?? (t = e()), Reflect.defineProperty(t, r, o));
      },
    },
  );
}
function yt(e) {
  return typeof e == 'bigint' ? e.toString() + 'n' : typeof e == 'string' ? `"${e}"` : `${e}`;
}
function Pn(e) {
  return Object.keys(e).filter(
    (t) => e[t]._zod.optin !== void 0 && e[t]._zod.optout === 'optional',
  );
}
var Xe = {
    safeint: [Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER],
    int32: [-2147483648, 2147483647],
    uint32: [0, 4294967295],
    float32: [-34028234663852886e22, 34028234663852886e22],
    float64: [-Number.MAX_VALUE, Number.MAX_VALUE],
  },
  wt = {
    int64: [BigInt('-9223372036854775808'), BigInt('9223372036854775807')],
    uint64: [BigInt(0), BigInt('18446744073709551615')],
  };
function vl(e, t) {
  let n = e._zod.def,
    r = n.checks;
  if (r && r.length > 0)
    throw new Error('.pick() cannot be used on object schemas containing refinements');
  let i = {};
  return ($e(i, e, vt(e, t)), ee(e, de(n, { shape: i, checks: [] })));
}
function vt(e, t) {
  let n = le(e),
    r = [];
  for (let o of Reflect.ownKeys(t)) {
    if (!Object.getOwnPropertyDescriptor(n, o)?.enumerable)
      throw new Error(`Unrecognized key: "${String(o)}"`);
    t[o] && r.push(o);
  }
  return r;
}
function kl(e, t) {
  let n = e._zod.def,
    r = n.checks;
  if (r && r.length > 0)
    throw new Error('.omit() cannot be used on object schemas containing refinements');
  let i = new Set(vt(e, t)),
    s = {};
  return (
    $e(
      s,
      e,
      Reflect.ownKeys(le(e)).filter((u) => !i.has(u)),
    ),
    ee(e, de(n, { shape: s, checks: [] }))
  );
}
function Sl(e, t) {
  if (!xe(t)) throw new Error('Invalid input to extend: expected a plain object');
  let n = e._zod.def.checks;
  if (n && n.length > 0) {
    let o = le(e);
    for (let i of Reflect.ownKeys(t))
      if (Object.getOwnPropertyDescriptor(o, i) !== void 0)
        throw new Error(
          'Cannot overwrite keys on object schemas containing refinements. Use `.safeExtend()` instead.',
        );
  }
  return ee(e, de(e._zod.def, { shape: Ho(e, t) }));
}
function Ho(e, t) {
  let n = {};
  return ($e(n, e, Reflect.ownKeys(le(e))), ml(n, t), n);
}
function $l(e, t) {
  if (!xe(t)) throw new Error('Invalid input to safeExtend: expected a plain object');
  return ee(e, de(e._zod.def, { shape: Ho(e, t) }));
}
function El(e, t) {
  if (!t?._zod?.def)
    throw new Error(
      'Invalid input to merge: expected an object schema. To merge a plain shape, use `.extend()`.',
    );
  if (e._zod.def.checks?.length)
    throw new Error(
      '.merge() cannot be used on object schemas containing refinements. Use .safeExtend() instead.',
    );
  let n = {};
  ($e(n, e, Reflect.ownKeys(le(e))), $e(n, t, Reflect.ownKeys(le(t))));
  let r = de(e._zod.def, {
    shape: n,
    get catchall() {
      return t._zod.def.catchall;
    },
    checks: t._zod.def.checks ?? [],
  });
  return ee(e, r);
}
function Pl(e, t, n, r = 'partial') {
  let i = t._zod.def.checks;
  if (i && i.length > 0)
    throw new Error(`.${r}() cannot be used on object schemas containing refinements`);
  let u = n ? new Set(vt(t, n)) : void 0,
    d = {};
  return (
    $e(
      d,
      t,
      Reflect.ownKeys(le(t)),
      e && ((p, f) => (u && !u.has(f) ? p : new e({ type: 'optional', innerType: p }))),
    ),
    ee(t, de(t._zod.def, { shape: d, checks: [] }))
  );
}
function Ol(e, t, n) {
  let r = n ? new Set(vt(t, n)) : void 0,
    o = {};
  return (
    $e(o, t, Reflect.ownKeys(le(t)), (i, s) =>
      r && !r.has(s) ? i : new e({ type: 'nonoptional', innerType: i }),
    ),
    ee(t, de(t._zod.def, { shape: o }))
  );
}
function oe(e, t = 0) {
  if (e.aborted === !0) return !0;
  for (let n = t; n < e.issues.length; n++) if (e.issues[n]?.continue !== !0) return !0;
  return !1;
}
function On(e, t = 0) {
  if (e.aborted === !0) return !0;
  for (let n = t; n < e.issues.length; n++) if (e.issues[n]?.continue === !1) return !0;
  return !1;
}
function fe(e, t) {
  return t.map((n) => {
    var r;
    return ((r = n).path ?? (r.path = []), n.path.unshift(e), n);
  });
}
function Ce(e) {
  return typeof e == 'string' ? e : e?.message;
}
function kt(e) {
  let t = [];
  for (let n of e ?? []) {
    let r = n._zod.def;
    if (!/_(length|size)$|_equals$/.test(r.check)) break;
    let o = r.maximum ?? r.length ?? r.size;
    o >= 0 && t.push([o, n]);
  }
  return t;
}
function Ye(e, t, n) {
  var r;
  for (let o = t; o < e.length; o++) (r = e[o]).schema ?? (r.schema = n);
}
function ie(e, t, n) {
  var r;
  let o = e.inst?._zod?.traits;
  o?.has('$ZodType') &&
    (o.has('$ZodCheck') ? ((r = e).schema ?? (r.schema = e.inst)) : (e.schema = e.inst));
  let i = e.schema !== e.inst ? e.schema?._zod.def?.error : void 0,
    s = e.message
      ? e.message
      : (Ce(e.inst?._zod.def?.error?.(e)) ??
        Ce(i?.(e)) ??
        Ce(t?.error?.(e)) ??
        Ce(n.customError?.(e)) ??
        Ce(n.localeError?.(e)) ??
        'Invalid input'),
    u = {};
  for (let d of Object.keys(e))
    d === 'inst' ||
      d === 'schema' ||
      d === 'continue' ||
      d === 'input' ||
      d === '__proto__' ||
      (u[d] = e[d]);
  return (u.path ?? (u.path = []), (u.message = s), t?.reportInput && (u.input = e.input), u);
}
function Bo(e) {
  return e instanceof Set
    ? 'set'
    : e instanceof Map
      ? 'map'
      : e instanceof File
        ? 'file'
        : 'unknown';
}
var Il = /[\uD800-\uDBFF]/;
function Qe(e) {
  let t = e.length;
  if (!Il.test(e)) return t;
  let n = t;
  for (let r = 0; r < t - 1; r++)
    (e.charCodeAt(r) & 64512) === 55296 && (e.charCodeAt(r + 1) & 64512) === 56320 && (n--, r++);
  return n;
}
function et(e) {
  return Array.isArray(e) ? 'array' : typeof e == 'string' ? 'string' : 'unknown';
}
function In(e) {
  let t = typeof e;
  switch (t) {
    case 'number':
      return Number.isNaN(e) ? 'nan' : 'number';
    case 'object': {
      if (e === null) return 'null';
      if (Array.isArray(e)) return 'array';
      let n = e;
      if (n && Object.getPrototypeOf(n) !== Object.prototype && 'constructor' in n && n.constructor)
        return n.constructor.name;
    }
  }
  return t;
}
function Ne(...e) {
  let [t, n, r] = e;
  return typeof t == 'string' ? { message: t, code: 'custom', input: n, inst: r } : { ...t };
}
function Zl(e) {
  return Object.entries(e)
    .filter(([t, n]) => Number.isNaN(Number.parseInt(t, 10)))
    .map((t) => t[1]);
}
function Jo(e) {
  let t = atob(e),
    n = new Uint8Array(t.length);
  for (let r = 0; r < t.length; r++) n[r] = t.charCodeAt(r);
  return n;
}
function Ko(e) {
  let t = '';
  for (let n = 0; n < e.length; n++) t += String.fromCharCode(e[n]);
  return btoa(t);
}
function Rl(e) {
  let t = e.replace(/-/g, '+').replace(/_/g, '/'),
    n = '='.repeat((4 - (t.length % 4)) % 4);
  return Jo(t + n);
}
function Cl(e) {
  return Ko(e).replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
}
function Tl(e) {
  let t = e.replace(/^0x/, '');
  if (t.length % 2 !== 0) throw new Error('Invalid hex string length');
  let n = new Uint8Array(t.length / 2);
  for (let r = 0; r < t.length; r += 2) n[r / 2] = Number.parseInt(t.slice(r, r + 2), 16);
  return n;
}
function jl(e) {
  return Array.from(e)
    .map((t) => t.toString(16).padStart(2, '0'))
    .join('');
}
var yn = class {
  constructor(...t) {}
};
function Zn(e, t) {
  for (let n in t) {
    let r = Object.getOwnPropertyDescriptor(t, n);
    r.get ? Object.defineProperty(e, n, { ...r, enumerable: !1 }) : Nl(e, n, r.value);
  }
}
function be(e, t, n, r = !0) {
  return (
    Object.defineProperty(e, t, { configurable: !0, writable: !0, enumerable: r, value: n }),
    n
  );
}
function St(e, t, n) {
  return be(e, t, n, !1);
}
function Al(e, t) {
  for (let n in e) {
    let r = e[n];
    Object.defineProperty(t, n, {
      configurable: !0,
      enumerable: !0,
      get() {
        return be(this, n, r(this));
      },
      set(o) {
        be(this, n, o);
      },
    });
  }
  return t;
}
function Nl(e, t, n) {
  Object.defineProperty(e, t, {
    configurable: !0,
    get() {
      return this == null ? n : be(this, t, n.bind(this));
    },
    set(r) {
      be(this, t, r);
    },
  });
}
function Ml(e, t) {
  let n = Object.getPrototypeOf(e);
  return t in n ? void 0 : n;
}
var bn,
  _e = !1,
  Dl = {
    configurable: !0,
    get() {
      _e = !0;
    },
  };
function I(e, t, n) {
  let r = Object.getPrototypeOf(e._zod);
  if (t in r && bn !== e._zod) {
    bn = void 0;
    return;
  }
  ((bn = e._zod),
    Object.defineProperty(r, t, {
      configurable: !0,
      get() {
        Object.defineProperty(this, t, Dl);
        let o = _e;
        _e = !1;
        try {
          let i = n(this);
          return (
            _e
              ? delete this[t]
              : Object.defineProperty(this, t, { configurable: !0, writable: !0, value: i }),
            (_e = _e || o),
            i
          );
        } catch (i) {
          throw (delete this[t], (_e = _e || o), i);
        }
      },
      set(o) {
        Object.defineProperty(this, t, { configurable: !0, writable: !0, value: o });
      },
    }));
}
function Ll(e, t, n, r) {
  let o = Ml(e, t);
  o &&
    Object.defineProperty(o, t, {
      configurable: !0,
      get() {
        let i = { configurable: !0, writable: !0, enumerable: r, value: void 0 };
        return (
          Object.defineProperty(this, t, i),
          (i.value = n(this)),
          Object.defineProperty(this, t, i),
          i.value
        );
      },
      set(i) {
        Object.defineProperty(this, t, { configurable: !0, writable: !0, enumerable: r, value: i });
      },
    });
}
var Vo = '~constantCatch';
function Go(e) {
  let t = () => e;
  return ((t[Vo] = !0), t);
}
var Wo,
  Ee = Object.freeze({ status: 'aborted' }),
  Rn = { value: void 0, enumerable: !1 },
  Xo = 'captureStackTrace' in Error ? Error : null;
function Ul(e) {
  let t = Xo;
  if (t) {
    let n = t.stackTraceLimit;
    if (typeof n == 'number') {
      try {
        t.stackTraceLimit = 0;
      } catch {
        return ((Xo = null), new e());
      }
      try {
        return new e();
      } finally {
        t.stackTraceLimit = n;
      }
    }
  }
  return new e();
}
function z(e, t, n, r) {
  let o = {};
  function i(x) {
    ((this.def = x), (this.constr = _), (this.traits = new Set()));
  }
  i.prototype = o;
  let s = n,
    u = s && new WeakSet();
  function d(x, b) {
    if (x._zod) {
      if (x._zod.traits.has(e)) return;
    } else {
      Rn.value = new i(b);
      try {
        Object.defineProperty(x, '_zod', Rn);
      } finally {
        Rn.value = void 0;
      }
    }
    if ((x._zod.traits.add(e), t(x, b), u)) {
      let v = Object.getPrototypeOf(x),
        w = x._zod.constr.prototype,
        E = v;
      for (; E && E !== w;) E = Object.getPrototypeOf(E);
      let F = E ?? v;
      u.has(F) || (u.add(F), Zn(F, s));
    }
    let y = _.prototype;
    for (let v in y)
      Object.prototype.hasOwnProperty.call(y, v) && (v in x || (x[v] = y[v].bind(x)));
  }
  let p = r?.Parent ?? Object;
  class f extends p {}
  Object.defineProperty(f, 'name', { value: e });
  function _(x) {
    let b = r?.Parent ? Ul(f) : this;
    d(b, x);
    let y = b._zod.deferred;
    if (y) {
      for (let w of y) w();
      b._zod.deferred = void 0;
    }
    let v = globalThis.__zod_globalConfig?.postProcessor;
    return (v && v(b), b);
  }
  return (
    Object.defineProperty(_, 'init', { value: d }),
    Object.defineProperty(_, Symbol.hasInstance, {
      value: (x) => (r?.Parent && x instanceof r.Parent ? !0 : x?._zod?.traits?.has(e)),
    }),
    Object.defineProperty(_, 'name', { value: e }),
    _
  );
}
var se = class extends Error {
    constructor() {
      super('Encountered Promise during synchronous parse. Use .parseAsync() instead.');
    }
  },
  Me = class extends Error {
    constructor(t) {
      (super(`Encountered unidirectional transform during encode: ${t}`),
        (this.name = 'ZodEncodeError'));
    }
  };
(Wo = globalThis).__zod_globalConfig ?? (Wo.__zod_globalConfig = {});
var G = globalThis.__zod_globalConfig;
function W(e) {
  return (e && Object.assign(G, e), G);
}
function ql() {
  let e = this._zod;
  return (e.message ?? (e.message = JSON.stringify(e.def, Ae, 2)), e.message);
}
function Fl(e) {
  this._zod.message = e;
}
var Hl = { get: ql, set: Fl, enumerable: !0, configurable: !0 },
  Tn = { value: void 0, enumerable: !1 },
  Yo = new WeakSet([Object.prototype, Error.prototype]),
  Qo = (e, t) => {
    ((e.name = '$ZodError'),
      (Tn.value = t),
      Object.defineProperty(e, 'issues', Tn),
      (Tn.value = void 0),
      Object.defineProperty(e, 'message', Hl));
    let n = Object.getPrototypeOf(e);
    Yo.has(n) ||
      (Yo.add(n),
      Object.defineProperty(n, 'toString', {
        configurable: !0,
        enumerable: !1,
        get() {
          let r = () => this.message;
          return (
            Object.defineProperty(this, 'toString', { value: r, configurable: !0, writable: !0 }),
            r
          );
        },
        set(r) {
          Object.defineProperty(this, 'toString', { value: r, configurable: !0, writable: !0 });
        },
      }));
  },
  ei = z('$ZodError', Qo),
  Im = z('$ZodError', Qo, void 0, { Parent: Error });
function Bl(e, t, n) {
  return (
    Object.prototype.hasOwnProperty.call(e, t) ||
      (t === '__proto__'
        ? Object.defineProperty(e, t, {
            value: n(),
            writable: !0,
            enumerable: !0,
            configurable: !0,
          })
        : (e[t] = n())),
    e[t]
  );
}
function jn(e, t = (n) => n.message) {
  let n = {},
    r = [];
  for (let o of e.issues) o.path.length > 0 ? Bl(n, o.path[0], () => []).push(t(o)) : r.push(t(o));
  return { formErrors: r, fieldErrors: n };
}
function An(e, t = (n) => n.message) {
  let n = { _errors: [] },
    r = (o, i = []) => {
      for (let s of o.issues)
        if (s.code === 'invalid_union' && s.errors.length)
          s.errors.map((u) => r({ issues: u }, [...i, ...s.path]));
        else if (s.code === 'invalid_key') r({ issues: s.issues }, [...i, ...s.path]);
        else if (s.code === 'invalid_element') r({ issues: s.issues }, [...i, ...s.path]);
        else {
          let u = [...i, ...s.path];
          if (u.length === 0) n._errors.push(t(s));
          else {
            let d = n,
              p = 0;
            for (; p < u.length;) {
              let f = u[p],
                _ = p === u.length - 1;
              if (f === '_errors') {
                (_ && d._errors.push(t(s)), p++);
                continue;
              }
              Object.prototype.hasOwnProperty.call(d, f) ||
                Object.defineProperty(d, f, {
                  value: { _errors: [] },
                  enumerable: !0,
                  writable: !0,
                  configurable: !0,
                });
              let x = d[f];
              (_ && x._errors.push(t(s)), (d = x), p++);
            }
          }
        }
    };
  return (r(e), n);
}
function $t(e, t) {
  return { callee: t?.callee ?? e, Err: t?.Err };
}
var Et = (e) => {
  let t = (n, r, o, i) => {
    let s = o ? { ...o, async: !1 } : { async: !1 },
      u = n._zod.run({ value: r, issues: [] }, s);
    if (u instanceof Promise) throw new se();
    if (u.issues.length) {
      let d = new (i?.Err ?? e)(u.issues.map((p) => ie(p, s, W())));
      throw (xt(d, i?.callee ?? t), d);
    }
    return u.value;
  };
  return t;
};
var Pt = (e) => {
  let t = async (n, r, o, i) => {
    let s = o ? { ...o, async: !0 } : { async: !0 },
      u = n._zod.run({ value: r, issues: [] }, s);
    if ((u instanceof Promise && (u = await u), u.issues.length)) {
      let d = new (i?.Err ?? e)(u.issues.map((p) => ie(p, s, W())));
      throw (xt(d, i?.callee ?? t), d);
    }
    return u.value;
  };
  return t;
};
var Ot = (e) => (t, n, r) => {
  let o = r ? { ...r, async: !1 } : { async: !1 },
    i = t._zod.run({ value: n, issues: [] }, o);
  if (i instanceof Promise) throw new se();
  return i.issues.length ? ti(e, i.issues, o) : { success: !0, data: i.value };
};
function ti(e, t, n) {
  let r;
  return {
    success: !1,
    get error() {
      return (r || ((r = new e(t.map((o) => ie(o, n, W())))), (t = void 0), (n = void 0)), r);
    },
    set error(o) {
      ((r = o), (t = void 0), (n = void 0));
    },
  };
}
var It = (e) => async (t, n, r) => {
  let o = r ? { ...r, async: !0 } : { async: !0 },
    i = t._zod.run({ value: n, issues: [] }, o);
  return (
    i instanceof Promise && (i = await i),
    i.issues.length ? ti(e, i.issues, o) : { success: !0, data: i.value }
  );
};
var Jl = Symbol.for('zod.compile.invalid'),
  Kl = Symbol.for('zod.compile.fallback'),
  Nn = (e, t, n) => {
    let r = e._zod.bag.validator;
    if (r !== void 0) {
      if (r(t) !== Jl) return !0;
      if (r.definite === !0 && n === void 0) return !1;
    }
    return Vl(e, t, n);
  };
function Vl(e, t, n) {
  let r = n ? { ...n, async: !1, abortEarly: !0 } : { async: !1, abortEarly: !0 },
    o = e._zod.bag.fallbackRun,
    i;
  if (
    (o
      ? ((r[Kl] = !0), (i = o({ value: t, issues: [] }, r)))
      : (i = e._zod.run({ value: t, issues: [] }, r)),
    i instanceof Promise)
  )
    throw new se();
  return i.issues.length === 0;
}
var Mn = async (e, t, n) => {
    let r = n ? { ...n, async: !0, abortEarly: !0 } : { async: !0, abortEarly: !0 },
      o = e._zod.run({ value: t, issues: [] }, r);
    return (o instanceof Promise && (o = await o), o.issues.length === 0);
  },
  ni = (e) => {
    let t = Et(e),
      n = (r, o, i, s) => {
        let u = i ? { ...i, direction: 'backward' } : { direction: 'backward' };
        return t(r, o, u, $t(n, s));
      };
    return n;
  };
var ri = (e) => {
  let t = Et(e),
    n = (r, o, i, s) => t(r, o, i, $t(n, s));
  return n;
};
var oi = (e) => {
  let t = Pt(e),
    n = async (r, o, i, s) => {
      let u = i ? { ...i, direction: 'backward' } : { direction: 'backward' };
      return await t(r, o, u, $t(n, s));
    };
  return n;
};
var ii = (e) => {
  let t = Pt(e),
    n = async (r, o, i, s) => await t(r, o, i, $t(n, s));
  return n;
};
var si = (e) => (t, n, r) => {
  let o = r ? { ...r, direction: 'backward' } : { direction: 'backward' };
  return Ot(e)(t, n, o);
};
var ci = (e) => (t, n, r) => Ot(e)(t, n, r);
var ai = (e) => async (t, n, r) => {
  let o = r ? { ...r, direction: 'backward' } : { direction: 'backward' };
  return It(e)(t, n, o);
};
var ui = (e) => async (t, n, r) => It(e)(t, n, r);
var li = /^[cC][0-9a-z]{6,}$/,
  di = /^[0-9a-z]+$/,
  pi = /^[0-7][0-9A-HJKMNP-TV-Za-hjkmnp-tv-z]{25}$/,
  fi = /^[0-9a-vA-V]{20}$/,
  hi = /^[A-Za-z0-9]{27}$/,
  mi = /^[a-zA-Z0-9_-]{21}$/;
function zi(e) {
  return new RegExp(`^[a-zA-Z0-9_-]{${e}}$`);
}
var gi =
  /^P(?:(\d+W)|(?!.*W)(?=\d|T\d)(\d+Y)?(\d+M)?(\d+D)?(T(?=\d)(\d+H)?(\d+M)?(\d+([.,]\d+)?S)?)?)$/;
var _i = /^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})$/,
  Ln = (e) =>
    e
      ? new RegExp(
          `^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-${e}[0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12})$`,
        )
      : /^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$/;
var bi =
  /^(?:[A-Za-z0-9_'+\-]+\.)*[A-Za-z0-9_'+\-]*[A-Za-z0-9_+-]@(?:[A-Za-z0-9][A-Za-z0-9\-]*\.)+[A-Za-z]{2,}$/;
var Gl =
  '^(?=[\\s\\S]*[\\p{Extended_Pictographic}\\p{Regional_Indicator}\\u20E3])[\\p{Extended_Pictographic}\\p{Emoji_Component}]+$';
function xi() {
  return new RegExp(Gl, 'u');
}
var yi =
    /^(?:(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])\.){3}(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])$/,
  wi =
    /^(([0-9a-fA-F]{1,4}:){7}[0-9a-fA-F]{1,4}|([0-9a-fA-F]{1,4}:){1,7}:|([0-9a-fA-F]{1,4}:){1,6}:[0-9a-fA-F]{1,4}|([0-9a-fA-F]{1,4}:){1,5}(:[0-9a-fA-F]{1,4}){1,2}|([0-9a-fA-F]{1,4}:){1,4}(:[0-9a-fA-F]{1,4}){1,3}|([0-9a-fA-F]{1,4}:){1,3}(:[0-9a-fA-F]{1,4}){1,4}|([0-9a-fA-F]{1,4}:){1,2}(:[0-9a-fA-F]{1,4}){1,5}|[0-9a-fA-F]{1,4}:((:[0-9a-fA-F]{1,4}){1,6})|:((:[0-9a-fA-F]{1,4}){1,7}|:))$/;
var vi =
    /^((25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])\.){3}(25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])\/([0-9]|[1-2][0-9]|3[0-2])$/,
  ki =
    /^(([0-9a-fA-F]{1,4}:){7}[0-9a-fA-F]{1,4}|([0-9a-fA-F]{1,4}:){1,7}:|([0-9a-fA-F]{1,4}:){1,6}:[0-9a-fA-F]{1,4}|([0-9a-fA-F]{1,4}:){1,5}(:[0-9a-fA-F]{1,4}){1,2}|([0-9a-fA-F]{1,4}:){1,4}(:[0-9a-fA-F]{1,4}){1,3}|([0-9a-fA-F]{1,4}:){1,3}(:[0-9a-fA-F]{1,4}){1,4}|([0-9a-fA-F]{1,4}:){1,2}(:[0-9a-fA-F]{1,4}){1,5}|[0-9a-fA-F]{1,4}:((:[0-9a-fA-F]{1,4}){1,6})|:((:[0-9a-fA-F]{1,4}){1,7}|:))\/(12[0-8]|1[01][0-9]|[1-9]?[0-9])$/,
  Si = /^$|^(?:[0-9a-zA-Z+/]{4})*(?:(?:[0-9a-zA-Z+/]{2}==)|(?:[0-9a-zA-Z+/]{3}=))?$/,
  $i = /^(?:[A-Za-z0-9_-]{4})*(?:[A-Za-z0-9_-]{2,3})?$/;
var Ei = /^https?$/,
  Pi = /^\+[1-9]\d{6,14}$/;
var Oi =
  '(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))';
function Wl(e) {
  return new RegExp(`^${e}$`);
}
var Ii = Wl(Oi);
function Dn(e) {
  let t = '(?:[01]\\d|2[0-3]):[0-5]\\d';
  return typeof e.precision == 'number'
    ? e.precision === -1
      ? `${t}`
      : e.precision === 0
        ? `${t}:[0-5]\\d`
        : `${t}:[0-5]\\d\\.\\d{${e.precision}}`
    : e.seconds
      ? `${t}:[0-5]\\d(?:\\.\\d+)?`
      : `${t}(?::[0-5]\\d(?:\\.\\d+)?)?`;
}
function Zi(e) {
  return new RegExp(`^${Dn(e)}$`);
}
function Ri(e) {
  let t = ['Z'];
  e.offset && t.push('([+-](?:[01]\\d|2[0-3]):[0-5]\\d)');
  let n = `${Dn({ precision: e.precision, seconds: !0 })}(?:${t.join('|')})`,
    r = e.local ? `${n}|${Dn({ precision: e.precision })}` : n;
  return new RegExp(`^${Oi}T(?:${r})$`);
}
var Ci = /^[\s\S]{0,}$/;
var Un = /^-?\d+$/,
  tt = /^-?\d+(?:\.\d+)?$/,
  Ti = /^(?:true|false)$/i,
  ji = /^null$/i;
var Ai = /^[^A-Z]*$/,
  Ni = /^[^a-z]*$/;
var B = z('$ZodCheck', (e, t) => {
  var n;
  (e._zod ?? (e._zod = {}), (e._zod.def = t), (n = e._zod).onattach ?? (n.onattach = []));
});
var qn = (e) => {
    let t = e.value;
    return !wn(t) && t.length !== void 0;
  },
  Zt = { number: 'number', bigint: 'bigint', object: 'date' },
  Fn = z('$ZodCheckLessThan', (e, t) => {
    B.init(e, t);
    let n = Zt[typeof t.value];
    e._zod.check = (r) => {
      (t.inclusive ? r.value <= t.value : r.value < t.value) ||
        r.issues.push({
          origin: Zt[typeof r.value] ?? n,
          code: 'too_big',
          maximum: typeof t.value == 'object' ? t.value.getTime() : t.value,
          input: r.value,
          inclusive: t.inclusive,
          inst: e,
          continue: !t.abort,
        });
    };
  }),
  Hn = z('$ZodCheckGreaterThan', (e, t) => {
    B.init(e, t);
    let n = Zt[typeof t.value];
    e._zod.check = (r) => {
      (t.inclusive ? r.value >= t.value : r.value > t.value) ||
        r.issues.push({
          origin: Zt[typeof r.value] ?? n,
          code: 'too_small',
          minimum: typeof t.value == 'object' ? t.value.getTime() : t.value,
          input: r.value,
          inclusive: t.inclusive,
          inst: e,
          continue: !t.abort,
        });
    };
  }),
  Mi = z('$ZodCheckMultipleOf', (e, t) => {
    (B.init(e, t),
      (e._zod.check = (n) => {
        if (typeof n.value != typeof t.value)
          throw new Error('Cannot mix number and bigint in multiple_of check.');
        (typeof n.value == 'bigint'
          ? t.value !== BigInt(0) && n.value % t.value === BigInt(0)
          : vn(n.value, t.value) === 0) ||
          n.issues.push({
            origin: typeof n.value,
            code: 'not_multiple_of',
            divisor: t.value,
            input: n.value,
            inst: e,
            continue: !t.abort,
          });
      }));
  }),
  Di = z('$ZodCheckNumberFormat', (e, t) => {
    (B.init(e, t), (t.format = t.format || 'float64'));
    let n = t.format?.includes('int'),
      r = n ? 'int' : 'number',
      [o, i] = Xe[t.format];
    e._zod.check = (s) => {
      let u = s.value;
      if (n) {
        if (!Number.isInteger(u)) {
          s.issues.push({
            expected: r,
            format: t.format,
            code: 'invalid_type',
            continue: !1,
            input: u,
            inst: e,
          });
          return;
        }
        if (!Number.isSafeInteger(u)) {
          u > 0
            ? s.issues.push({
                input: u,
                code: 'too_big',
                maximum: Number.MAX_SAFE_INTEGER,
                note: 'Integers must be within the safe integer range.',
                inst: e,
                origin: r,
                inclusive: !0,
                continue: !t.abort,
              })
            : s.issues.push({
                input: u,
                code: 'too_small',
                minimum: Number.MIN_SAFE_INTEGER,
                note: 'Integers must be within the safe integer range.',
                inst: e,
                origin: r,
                inclusive: !0,
                continue: !t.abort,
              });
          return;
        }
      }
      (u < o &&
        s.issues.push({
          origin: 'number',
          input: u,
          code: 'too_small',
          minimum: o,
          inclusive: !0,
          inst: e,
          continue: !t.abort,
        }),
        u > i &&
          s.issues.push({
            origin: 'number',
            input: u,
            code: 'too_big',
            maximum: i,
            inclusive: !0,
            inst: e,
            continue: !t.abort,
          }));
    };
  });
var Li = z('$ZodCheckMaxLength', (e, t) => {
    var n;
    (B.init(e, t),
      (n = e._zod.def).when ?? (n.when = qn),
      (e._zod.check = (r) => {
        let o = r.value,
          i = o.length;
        if ((typeof o == 'string' && i > t.maximum ? Qe(o) : i) <= t.maximum) return;
        let u = et(o);
        r.issues.push({
          origin: u,
          code: 'too_big',
          maximum: t.maximum,
          inclusive: !0,
          input: o,
          inst: e,
          continue: !t.abort,
        });
      }));
  }),
  Ui = z('$ZodCheckMinLength', (e, t) => {
    var n;
    (B.init(e, t),
      (n = e._zod.def).when ?? (n.when = qn),
      (e._zod.check = (r) => {
        let o = r.value,
          i = o.length;
        if ((typeof o == 'string' && i >= t.minimum && i < t.minimum * 2 ? Qe(o) : i) >= t.minimum)
          return;
        let u = et(o);
        r.issues.push({
          origin: u,
          code: 'too_small',
          minimum: t.minimum,
          inclusive: !0,
          input: o,
          inst: e,
          continue: !t.abort,
        });
      }));
  }),
  qi = z('$ZodCheckLengthEquals', (e, t) => {
    var n;
    (B.init(e, t),
      (n = e._zod.def).when ?? (n.when = qn),
      (e._zod.check = (r) => {
        let o = r.value,
          i = o.length,
          s = typeof o == 'string' && i >= t.length && i <= t.length * 2 ? Qe(o) : i;
        if (s === t.length) return;
        let u = et(o),
          d = s > t.length;
        r.issues.push({
          origin: u,
          ...(d
            ? { code: 'too_big', maximum: t.length }
            : { code: 'too_small', minimum: t.length }),
          inclusive: !0,
          exact: !0,
          input: r.value,
          inst: e,
          continue: !t.abort,
        });
      }));
  }),
  nt = z('$ZodCheckStringFormat', (e, t) => {
    var n, r;
    (B.init(e, t),
      t.pattern
        ? ((n = e._zod).check ??
          (n.check = (o) => {
            ((t.pattern.lastIndex = 0),
              !t.pattern.test(o.value) &&
                o.issues.push({
                  origin: 'string',
                  code: 'invalid_format',
                  format: t.format,
                  input: o.value,
                  ...(t.pattern ? { pattern: t.pattern.toString() } : {}),
                  inst: e,
                  continue: !t.abort,
                }));
          }))
        : ((r = e._zod).check ?? (r.check = () => {})));
  }),
  Fi = z('$ZodCheckRegex', (e, t) => {
    (nt.init(e, t),
      (e._zod.check = (n) => {
        ((t.pattern.lastIndex = 0),
          !t.pattern.test(n.value) &&
            n.issues.push({
              origin: 'string',
              code: 'invalid_format',
              format: 'regex',
              input: n.value,
              pattern: t.pattern.toString(),
              inst: e,
              continue: !t.abort,
            }));
      }));
  }),
  Hi = z('$ZodCheckLowerCase', (e, t) => {
    (t.pattern ?? (t.pattern = Ai), nt.init(e, t));
  }),
  Bi = z('$ZodCheckUpperCase', (e, t) => {
    (t.pattern ?? (t.pattern = Ni), nt.init(e, t));
  }),
  Ji = z('$ZodCheckIncludes', (e, t) => {
    B.init(e, t);
    let n = pe(t.includes),
      r = new RegExp(typeof t.position == 'number' ? `^.{${t.position},}${n}` : n);
    ((t.pattern = r),
      (e._zod.check = (o) => {
        o.value.includes(t.includes, t.position) ||
          o.issues.push({
            origin: 'string',
            code: 'invalid_format',
            format: 'includes',
            includes: t.includes,
            input: o.value,
            inst: e,
            continue: !t.abort,
          });
      }));
  }),
  Ki = z('$ZodCheckStartsWith', (e, t) => {
    B.init(e, t);
    let n = new RegExp(`^${pe(t.prefix)}.*`);
    (t.pattern ?? (t.pattern = n),
      (e._zod.check = (r) => {
        r.value.startsWith(t.prefix) ||
          r.issues.push({
            origin: 'string',
            code: 'invalid_format',
            format: 'starts_with',
            prefix: t.prefix,
            input: r.value,
            inst: e,
            continue: !t.abort,
          });
      }));
  }),
  Vi = z('$ZodCheckEndsWith', (e, t) => {
    B.init(e, t);
    let n = new RegExp(`.*${pe(t.suffix)}$`);
    (t.pattern ?? (t.pattern = n),
      (e._zod.check = (r) => {
        r.value.endsWith(t.suffix) ||
          r.issues.push({
            origin: 'string',
            code: 'invalid_format',
            format: 'ends_with',
            suffix: t.suffix,
            input: r.value,
            inst: e,
            continue: !t.abort,
          });
      }));
  });
var Gi = z('$ZodCheckOverwrite', (e, t) => {
  (B.init(e, t),
    (e._zod.check = (n) => {
      n.value = t.tx(n.value);
    }));
});
var Rt = class {
  constructor(t = [], n = {}) {
    ((this.content = []), (this.indent = 0), (this.args = t), (this.closed = n));
  }
  indented(t) {
    this.indent += 1;
    try {
      t(this);
    } finally {
      this.indent -= 1;
    }
  }
  write(t) {
    if (typeof t == 'function') {
      (t(this, { execution: 'sync' }), t(this, { execution: 'async' }));
      return;
    }
    let r = t
        .split(
          `
`,
        )
        .filter((s) => s),
      o = Math.min(...r.map((s) => s.length - s.trimStart().length)),
      i = r.map((s) => s.slice(o)).map((s) => ' '.repeat(this.indent * 2) + s);
    for (let s of i) this.content.push(s);
  }
  compile() {
    let t = Function,
      n = this?.content ?? [''];
    return new t(
      ...Object.keys(this.closed),
      `return function (${this.args.join(', ')}) {
${n.join(`
`)}
};`,
    )(...Object.values(this.closed));
  }
};
var Xi = { major: 4, minor: 6, patch: 7 };
var C = z(
    '$ZodType',
    (e, t) => {
      var n;
      (e ?? (e = {}), (e._zod.def = t), (e._zod.bag = e._zod.bag || {}), (e._zod.version = Xi));
      let r = e._zod.def.checks,
        o = e._zod.traits.has('$ZodCheck') ? [e, ...(r ?? [])] : r?.length ? [...r] : [];
      for (let i of o) for (let s of i._zod.onattach) s(e);
      if (o.length === 0)
        ((n = e._zod).deferred ?? (n.deferred = []),
          e._zod.deferred?.push(() => {
            e._zod.run = e._zod.parse;
          }));
      else {
        let i = (u, d, p) => {
            if (u.memo) return u;
            let f = oe(u),
              _;
            for (let x of d) {
              if (x._zod.def.when) {
                if (On(u) || !x._zod.def.when(u)) continue;
              } else if (f) continue;
              let b = u.issues.length,
                y = x._zod.check(u);
              if (y instanceof Promise && p?.async === !1) throw new se();
              if (_ || y instanceof Promise)
                _ = (_ ?? Promise.resolve()).then(async () => {
                  (await y, u.issues.length !== b && (Ye(u.issues, b, e), f || (f = oe(u, b))));
                });
              else {
                if (u.issues.length === b) continue;
                (Ye(u.issues, b, e), f || (f = oe(u, b)));
              }
            }
            return _ ? _.then(() => u) : u;
          },
          s = (u, d, p) => {
            if (oe(u)) return ((u.aborted = !0), u);
            let f = i(d, o, p);
            if (f instanceof Promise) {
              if (p.async === !1) throw new se();
              return f.then((_) => e._zod.parse(_, p));
            }
            return e._zod.parse(f, p);
          };
        e._zod.run = (u, d) => {
          if (d.skipChecks) return e._zod.parse(u, d);
          if (d.direction === 'backward') {
            let f = e._zod.parse({ value: u.value, issues: [] }, { ...d, skipChecks: !0 });
            return f instanceof Promise ? f.then((_) => s(_, u, d)) : s(f, u, d);
          }
          let p = e._zod.parse(u, d);
          if (p instanceof Promise) {
            if (d.async === !1) throw new se();
            return p.then((f) => i(f, o, d));
          }
          return i(p, o, d);
        };
      }
    },
    {
      get '~standard'() {
        return St(this, '~standard', Jn(this));
      },
      set '~standard'(e) {
        be(this, '~standard', e);
      },
    },
  ),
  as = (e, t) =>
    e.issues.length ? { issues: e.issues.map((n) => ie(n, t, W())) } : { value: e.value };
async function Xl(e, t) {
  let n = { async: !0 };
  return as(await e._zod.run({ value: t, issues: [] }, n), n);
}
function Jn(e) {
  return {
    validate: (t) => {
      let n = { async: !1 };
      try {
        let r = e._zod.run({ value: t, issues: [] }, n);
        if (!(r instanceof Promise)) return as(r, n);
      } catch {}
      return Xl(e, t);
    },
    vendor: 'zod',
    version: 1,
  };
}
var At = z('$ZodString', (e, t) => {
    (C.init(e, t),
      (e._zod.pattern = t.pattern ?? Ci),
      (e._zod.parse = (n, r) => {
        if (t.coerce)
          try {
            n.value = String(n.value);
          } catch {}
        return (
          typeof n.value == 'string' ||
            n.issues.push({ expected: 'string', code: 'invalid_type', input: n.value, inst: e }),
          n
        );
      }));
  }),
  T = z('$ZodStringFormat', (e, t) => {
    (nt.init(e, t), At.init(e, t));
  }),
  us = z('$ZodGUID', (e, t) => {
    (t.pattern ?? (t.pattern = _i), T.init(e, t));
  }),
  ls = z('$ZodUUID', (e, t) => {
    if (t.version) {
      let r = { v1: 1, v2: 2, v3: 3, v4: 4, v5: 5, v6: 6, v7: 7, v8: 8 }[t.version];
      if (r === void 0) throw new Error(`Invalid UUID version: "${t.version}"`);
      t.pattern ?? (t.pattern = Ln(r));
    } else t.pattern ?? (t.pattern = Ln());
    T.init(e, t);
  }),
  ds = z('$ZodEmail', (e, t) => {
    (t.pattern ?? (t.pattern = bi), T.init(e, t));
  }),
  ps = 1,
  Tt = 2;
function fs(e) {
  try {
    return typeof URL < 'u' && typeof URL.canParse == 'function'
      ? URL.canParse(e)
      : (new URL(e), !0);
  } catch {
    return !1;
  }
}
function Yl(e, t) {
  return !('normalize' in t) && !('hostname' in t) && !('protocol' in t) ? fs(e) || Tt : Ql(e, t);
}
function Ql(e, t) {
  if (!t.normalize && t.protocol?.source === Ei.source && !/^https?:\/\//i.test(e)) return ps;
  try {
    if (typeof URL < 'u') {
      let n = URL;
      if (typeof n.parse == 'function') return n.parse(e) ?? Tt;
    }
    return new URL(e);
  } catch {
    return Tt;
  }
}
var ed = /[\t\n\r]/g;
function Yi(e) {
  return e.replace(ed, '');
}
function td(e, t) {
  return ((t.lastIndex = 0), t.test(e.hostname));
}
function nd(e, t) {
  return (
    (t.lastIndex = 0),
    t.test(e.protocol.endsWith(':') ? e.protocol.slice(0, -1) : e.protocol)
  );
}
var hs = z('$ZodURL', (e, t) => {
    (T.init(e, t),
      (e._zod.check = (n) => {
        try {
          let r = n.value.trim(),
            o = Yl(r, t);
          if (o === ps) {
            n.issues.push({
              code: 'invalid_format',
              format: 'url',
              note: 'Invalid URL format',
              input: n.value,
              inst: e,
              continue: !t.abort,
            });
            return;
          }
          if (o === Tt) {
            n.issues.push({
              code: 'invalid_format',
              format: 'url',
              input: n.value,
              inst: e,
              continue: !t.abort,
            });
            return;
          }
          if (o === !0) {
            n.value = Yi(r);
            return;
          }
          (t.hostname &&
            !td(o, t.hostname) &&
            n.issues.push({
              code: 'invalid_format',
              format: 'url',
              note: 'Invalid hostname',
              pattern: t.hostname.source,
              input: n.value,
              inst: e,
              continue: !t.abort,
            }),
            t.protocol &&
              !nd(o, t.protocol) &&
              n.issues.push({
                code: 'invalid_format',
                format: 'url',
                note: 'Invalid protocol',
                pattern: t.protocol.source,
                input: n.value,
                inst: e,
                continue: !t.abort,
              }),
            (n.value = t.normalize ? o.href : Yi(r)));
          return;
        } catch {
          n.issues.push({
            code: 'invalid_format',
            format: 'url',
            input: n.value,
            inst: e,
            continue: !t.abort,
          });
        }
      }));
  }),
  ms = z('$ZodEmoji', (e, t) => {
    (t.pattern ?? (t.pattern = xi()), T.init(e, t));
  }),
  zs = z('$ZodNanoID', (e, t) => {
    if (t.length !== void 0 && (!Number.isInteger(t.length) || t.length < 1))
      throw new Error(`Invalid nanoid length: ${t.length}`);
    (t.pattern ?? (t.pattern = t.length === void 0 ? mi : zi(t.length)), T.init(e, t));
  }),
  gs = z('$ZodCUID', (e, t) => {
    (t.pattern ?? (t.pattern = li), T.init(e, t));
  }),
  _s = z('$ZodCUID2', (e, t) => {
    (t.pattern ?? (t.pattern = di), T.init(e, t));
  }),
  bs = z('$ZodULID', (e, t) => {
    (t.pattern ?? (t.pattern = pi), T.init(e, t));
  }),
  xs = z('$ZodXID', (e, t) => {
    (t.pattern ?? (t.pattern = fi), T.init(e, t));
  }),
  ys = z('$ZodKSUID', (e, t) => {
    (t.pattern ?? (t.pattern = hi), T.init(e, t));
  }),
  ws = z('$ZodISODateTime', (e, t) => {
    (t.pattern ?? (t.pattern = Ri(t)), T.init(e, t));
  }),
  vs = z('$ZodISODate', (e, t) => {
    (t.pattern ?? (t.pattern = Ii), T.init(e, t));
  }),
  ks = z('$ZodISOTime', (e, t) => {
    (t.pattern ?? (t.pattern = Zi(t)), T.init(e, t));
  }),
  Ss = z('$ZodISODuration', (e, t) => {
    (t.pattern ?? (t.pattern = gi), T.init(e, t));
  }),
  $s = z('$ZodIPv4', (e, t) => {
    (t.pattern ?? (t.pattern = yi), T.init(e, t));
  }),
  rd = /^[0-9a-fA-F:.]+$/;
function Es(e) {
  return rd.test(e) ? fs(`http://[${e}]`) : !1;
}
var Ps = z('$ZodIPv6', (e, t) => {
  (t.pattern ?? (t.pattern = wi),
    T.init(e, t),
    (e._zod.check = (n) => {
      Es(n.value) ||
        n.issues.push({
          code: 'invalid_format',
          format: 'ipv6',
          input: n.value,
          inst: e,
          continue: !t.abort,
        });
    }));
});
var Os = z('$ZodCIDRv4', (e, t) => {
  (t.pattern ?? (t.pattern = vi), T.init(e, t));
});
function od(e) {
  let t = e.split('/');
  if (t.length !== 2) return !1;
  let [n, r] = t;
  if (!r) return !1;
  let o = Number(r);
  return `${o}` !== r || o < 0 || o > 128 ? !1 : Es(n);
}
var Is = z('$ZodCIDRv6', (e, t) => {
  (t.pattern ?? (t.pattern = ki),
    T.init(e, t),
    (e._zod.check = (n) => {
      od(n.value) ||
        n.issues.push({
          code: 'invalid_format',
          format: 'cidrv6',
          input: n.value,
          inst: e,
          continue: !t.abort,
        });
    }));
});
function Zs(e) {
  if (e === '') return !0;
  if (/\s/.test(e) || e.length % 4 !== 0) return !1;
  try {
    return (atob(e), !0);
  } catch {
    return !1;
  }
}
var Kn = /^[0-9a-zA-Z+/]*={0,2}$/,
  Rs = z('$ZodBase64', (e, t) => {
    (t.pattern ?? (t.pattern = Kn),
      T.init(e, t),
      (e._zod.check = (n) => {
        Zs(n.value) ||
          n.issues.push({
            code: 'invalid_format',
            format: 'base64',
            input: n.value,
            inst: e,
            continue: !t.abort,
          });
      }));
  }),
  Nt = /^[A-Za-z0-9_-]*$/;
function id(e) {
  if (!Nt.test(e)) return !1;
  let t = e.replace(/[-_]/g, (r) => (r === '-' ? '+' : '/')),
    n = t.padEnd(Math.ceil(t.length / 4) * 4, '=');
  return Zs(n);
}
var Cs = z('$ZodBase64URL', (e, t) => {
    (t.pattern ?? (t.pattern = Nt),
      T.init(e, t),
      (e._zod.check = (n) => {
        id(n.value) ||
          n.issues.push({
            code: 'invalid_format',
            format: 'base64url',
            input: n.value,
            inst: e,
            continue: !t.abort,
          });
      }));
  }),
  Ts = z('$ZodE164', (e, t) => {
    (t.pattern ?? (t.pattern = Pi), T.init(e, t));
  });
function sd(e, t = null) {
  try {
    let n = e.split('.');
    if (n.length !== 3) return !1;
    let [r] = n;
    if (!r) return !1;
    let o = JSON.parse(atob(r));
    return !(('typ' in o && o?.typ !== 'JWT') || !o.alg || (t && (!('alg' in o) || o.alg !== t)));
  } catch {
    return !1;
  }
}
var js = z('$ZodJWT', (e, t) => {
  (T.init(e, t),
    (e._zod.check = (n) => {
      sd(n.value, t.alg) ||
        n.issues.push({
          code: 'invalid_format',
          format: 'jwt',
          input: n.value,
          inst: e,
          continue: !t.abort,
        });
    }));
});
var Vn = z('$ZodNumber', (e, t) => {
    (C.init(e, t),
      (e._zod.pattern = tt),
      (e._zod.parse = (n, r) => {
        if (t.coerce)
          try {
            n.value = Number(n.value);
          } catch {}
        let o = n.value;
        if (typeof o == 'number' && !Number.isNaN(o) && Number.isFinite(o)) return n;
        let i =
          typeof o == 'number'
            ? Number.isNaN(o)
              ? 'NaN'
              : Number.isFinite(o)
                ? void 0
                : String(o)
            : void 0;
        return (
          n.issues.push({
            expected: 'number',
            code: 'invalid_type',
            input: o,
            inst: e,
            ...(i ? { received: i } : {}),
          }),
          n
        );
      }));
  }),
  As = z('$ZodNumberFormat', (e, t) => {
    (Di.init(e, t), Vn.init(e, t));
  }),
  Ns = z('$ZodBoolean', (e, t) => {
    (C.init(e, t),
      (e._zod.pattern = Ti),
      (e._zod.parse = (n, r) => {
        if (t.coerce)
          try {
            n.value = !!n.value;
          } catch {}
        let o = n.value;
        return (
          typeof o == 'boolean' ||
            n.issues.push({ expected: 'boolean', code: 'invalid_type', input: o, inst: e }),
          n
        );
      }));
  });
var Ms = z('$ZodNull', (e, t) => {
  (C.init(e, t),
    (e._zod.pattern = ji),
    (e._zod.values = new Set([null])),
    (e._zod.parse = (n, r) => {
      let o = n.value;
      return (
        o === null || n.issues.push({ expected: 'null', code: 'invalid_type', input: o, inst: e }),
        n
      );
    }));
});
var Ds = z('$ZodUnknown', (e, t) => {
    (C.init(e, t), (e._zod.parse = (n) => n));
  }),
  Ls = z('$ZodNever', (e, t) => {
    (C.init(e, t),
      (e._zod.parse = (n, r) => (
        n.issues.push({ expected: 'never', code: 'invalid_type', input: n.value, inst: e }),
        n
      )));
  });
function cd(e, t) {
  let n = kt(e._zod.def.checks);
  if (!n.length) return;
  let r = Math.min(...n.map((i) => i[0])),
    o = e._zod.parse;
  e._zod.parse = (i, s) => {
    let u = t(i.value);
    if (u > r && !s?.skipChecks && s?.direction !== 'backward') {
      for (let [d, p] of kt(e._zod.def.checks))
        if (u > d && p._zod.def.when(i)) {
          let f = i.issues.length;
          return (p._zod.check(i), (i.issues[f].continue = !1), Ye(i.issues, f, e), i);
        }
    }
    return o(i, s);
  };
}
var ad = (e) => (Array.isArray(e) ? e.length : -1);
function Qi(e, t, n) {
  (e.issues.length && t.issues.push(...fe(n, e.issues)), (t.value[n] = e.value));
}
var Us = z('$ZodArray', (e, t) => {
  C.init(e, t);
  let n = G.memoizer;
  (n?.attach(e),
    (e._zod.parse = (r, o) => {
      let i = r.value;
      if (!Array.isArray(i))
        return (r.issues.push({ expected: 'array', code: 'invalid_type', input: i, inst: e }), r);
      r.value = n ? n.alloc(e, r, Array(i.length), o) : Array(i.length);
      let s = [],
        u = o?.abortEarly;
      for (let d = 0; d < i.length; d++) {
        let p = i[d],
          f = t.element._zod.run({ value: p, issues: [] }, o);
        if (f instanceof Promise) s.push(f.then((_) => Qi(_, r, d)));
        else if ((Qi(f, r, d), u && f.issues.length !== 0 && oe(f))) break;
      }
      return s.length ? Promise.all(s).then(() => r) : r;
    }),
    cd(e, ad));
});
function jt(e, t, n, r, o, i) {
  let s = n in r,
    u = i === 'optional';
  if (!(!s && u && o === 'optional')) {
    if (e.issues.length) {
      if (o !== void 0 && u && !s) return;
      t.issues.push(...fe(n, e.issues));
    }
    if (!s && o === void 0) {
      e.issues.length ||
        t.issues.push({ code: 'invalid_type', expected: 'nonoptional', input: void 0, path: [n] });
      return;
    }
    e.value === void 0
      ? (s || (o === 'defaulted' && !u)) && (t.value[n] = void 0)
      : (t.value[n] = e.value);
  }
}
var ud = [];
function qs(e) {
  let t = Object.keys(e.shape),
    n = Object.getOwnPropertySymbols(e.shape),
    r = n.length ? n : ud,
    o = r.length ? [...t, ...r] : t;
  for (let s of o)
    if (!e.shape?.[s]?._zod?.traits?.has('$ZodType'))
      throw new Error(`Invalid element at key "${String(s)}": expected a Zod schema`);
  let i = Pn(e.shape);
  return {
    ...e,
    allKeys: o,
    symbolKeys: r,
    keySet: new Set(t),
    numKeys: t.length,
    optionalKeys: new Set(i),
  };
}
function Fs(e, t, n, r, o, i, s) {
  let u = [],
    d = o.keySet,
    p = o.catchall._zod,
    f = p.def.type,
    _ = p.optin,
    x = p.optout,
    b = 0;
  for (let y in t) {
    if (s && n.issues.length !== b) {
      if (oe(n, b)) break;
      b = n.issues.length;
    }
    if (d.has(y)) continue;
    if (y === '__proto__') {
      f === 'never' && u.push(y);
      continue;
    }
    if (f === 'never') {
      u.push(y);
      continue;
    }
    let v = p.run({ value: t[y], issues: [] }, r);
    v instanceof Promise ? e.push(v.then((w) => jt(w, n, y, t, _, x))) : jt(v, n, y, t, _, x);
  }
  return (
    u.length &&
      n.issues.push({ code: 'unrecognized_keys', keys: u, input: t, inst: i, continue: !0 }),
    e.length ? Promise.all(e).then(() => n) : n
  );
}
var ld = z('$ZodObject', (e, t) => {
    C.init(e, t);
    let n = Object.getOwnPropertyDescriptor(t, 'shape'),
      r = n?.get ? n.get.raw : (t.shape ?? {});
    if (r) {
      let p = () => {
        let f = { ...r };
        return (Object.defineProperty(t, 'shape', { value: f }), (p.raw = f), f);
      };
      ((p.raw = r), Object.defineProperty(t, 'shape', { get: p }));
    }
    let o = Ve(() => qs(t));
    I(e, 'propValues', (p) => {
      let f = p.def.shape,
        _ = {};
      for (let x in f) {
        let b = f[x]._zod;
        if (b.values) {
          Object.prototype.hasOwnProperty.call(_, x) || Q(_, x, new Set());
          for (let y of b.values) _[x].add(y);
          b.optin !== void 0 && _[x].add(void 0);
        }
      }
      return _;
    });
    let i = Te,
      s = t.catchall,
      u,
      d = G.memoizer;
    (d?.attach(e),
      (e._zod.parse = (p, f) => {
        u ?? (u = o.value);
        let _ = p.value;
        if (!i(_))
          return (
            p.issues.push({ expected: 'object', code: 'invalid_type', input: _, inst: e }),
            p
          );
        p.value = d ? d.alloc(e, p, {}, f) : {};
        let x = [],
          b = u.shape,
          y = f?.abortEarly,
          v = p.issues.length;
        for (let w of u.allKeys) {
          if (y && p.issues.length !== v) {
            if (oe(p, v)) break;
            v = p.issues.length;
          }
          if (w === '__proto__') continue;
          let E = b[w],
            F = E._zod.optin,
            X = E._zod.optout,
            Se = E._zod.run({ value: _[w], issues: [] }, f);
          Se instanceof Promise
            ? x.push(Se.then((q) => jt(q, p, w, _, F, X)))
            : jt(Se, p, w, _, F, X);
        }
        return s
          ? Fs(x, _, p, f, o.value, e, y === !0)
          : x.length
            ? Promise.all(x).then(() => p)
            : p;
      }));
  }),
  Hs = z('$ZodObjectJIT', (e, t) => {
    ld.init(e, t);
    let n = e._zod.parse,
      r = Ve(() => qs(t)),
      o = G.memoizer,
      i = (b) => {
        let y = r.value,
          v = y.symbolKeys,
          w = new Rt(['payload', 'ctx'], { shape: b, inst: e, memo: o, syms: v }),
          E = (q) => `shape[${q}]._zod.run({ value: input[${q}], issues: [] }, ctx)`,
          F = (q, R) => `
          let ${q}_ab = false;
          for (let i = 0; i < ${q}.issues.length; i++) {
            const iss = ${q}.issues[i];
            iss.path = iss.path ? [${R}, ...iss.path] : [${R}];
            payload.issues.push(iss);
            if (iss.continue !== true) ${q}_ab = true;
          }
          if (${q}_ab && ctx && ctx.abortEarly) {
            payload.value = newResult;
            return payload;
          }`;
        w.write('const input = payload.value;');
        let X = Object.create(null),
          Se = 0;
        for (let q of y.allKeys) X[q] = `key_${Se++}`;
        w.write(
          o ? 'const newResult = memo.alloc(inst, payload, {}, ctx);' : 'const newResult = {};',
        );
        for (let q of y.allKeys) {
          if (q === '__proto__') continue;
          let R = X[q],
            ae = typeof q == 'symbol' ? `syms[${v.indexOf(q)}]` : kn(q),
            ln = `${ae} in input`,
            $o = b[q],
            dn = $o?._zod?.optin,
            Eo = dn !== void 0,
            Bu = $o?._zod?.optout === 'optional';
          if ((w.write(`const ${R} = ${E(ae)};`), Eo && Bu)) {
            let Ju =
              dn === 'optional' ? `${R}_present` : `${R}.value !== undefined || ${R}_present`;
            w.write(`
        const ${R}_present = ${ln};
        if (!${R}.issues.length || ${R}_present) {
          if (${R}.issues.length) {${F(R, ae)}
          }

          if (${Ju}) {
            newResult[${ae}] = ${R}.value;
          }
        }

      `);
          } else
            Eo
              ? (w.write(`
        if (${R}.issues.length) {${F(R, ae)}
        }
      `),
                dn === 'defaulted'
                  ? w.write(`newResult[${ae}] = ${R}.value;`)
                  : w.write(`
        if (${R}.value !== undefined || ${ln}) {
          newResult[${ae}] = ${R}.value;
        }
      `))
              : w.write(`
        const ${R}_present = ${ln};
        if (${R}.issues.length) {${F(R, ae)}
        }
        if (!${R}_present && !${R}.issues.length) {
          payload.issues.push({
            code: "invalid_type",
            expected: "nonoptional",
            input: undefined,
            path: [${ae}]
          });
          if (ctx && ctx.abortEarly) {
            payload.value = newResult;
            return payload;
          }
        }

        if (${R}_present) {
          newResult[${ae}] = ${R}.value;
        }

      `);
        }
        return (w.write('payload.value = newResult;'), w.write('return payload;'), w.compile());
      },
      s,
      u = Te,
      d = !G.jitless,
      f = d && $n.value,
      _ = t.catchall,
      x;
    e._zod.parse = (b, y) => {
      x ?? (x = r.value);
      let v = b.value;
      return u(v)
        ? d && f && y?.async === !1 && y.jitless !== !0
          ? (s || (s = i(t.shape)),
            (b = s(b, y)),
            _ ? Fs([], v, b, y, x, e, y?.abortEarly === !0) : b)
          : n(b, y)
        : (b.issues.push({ expected: 'object', code: 'invalid_type', input: v, inst: e }), b);
    };
  });
function es(e, t, n, r) {
  for (let i of e) if (i.issues.length === 0) return ((t.value = i.value), t);
  let o = e.filter((i) => !oe(i));
  return o.length === 1
    ? ((t.value = o[0].value), o[0])
    : (t.issues.push({
        code: 'invalid_union',
        input: t.value,
        inst: n,
        errors: e.map((i) => i.issues.map((s) => ie(s, r, W()))),
      }),
      t);
}
var Bs = z('$ZodUnion', (e, t) => {
  (C.init(e, t),
    I(e, 'optin', (r) =>
      r.def.options.some((o) => o._zod.optin === 'defaulted')
        ? 'defaulted'
        : r.def.options.some((o) => o._zod.optin !== void 0)
          ? 'optional'
          : void 0,
    ),
    I(e, 'optout', (r) =>
      r.def.options.some((o) => o._zod.optout === 'optional') ? 'optional' : void 0,
    ),
    I(e, 'values', (r) => {
      if (r.def.options.every((o) => o._zod.values))
        return new Set(r.def.options.flatMap((o) => Array.from(o._zod.values)));
    }),
    I(e, 'pattern', (r) => {
      if (r.def.options.every((o) => o._zod.pattern)) {
        let o = r.def.options.map((i) => i._zod.pattern);
        return new RegExp(`^(${o.map((i) => Ge(i.source)).join('|')})$`);
      }
    }));
  let n = t.options.length === 1 ? t.options[0]._zod.run : null;
  e._zod.parse = (r, o) => {
    if (n) return n(r, o);
    let i = !1,
      s = [];
    for (let u of t.options) {
      let d = u._zod.run({ value: r.value, issues: [] }, o);
      if (d instanceof Promise) (s.push(d), (i = !0));
      else {
        if (d.issues.length === 0) return d;
        s.push(d);
      }
    }
    return i ? Promise.all(s).then((u) => es(u, r, e, o)) : es(s, r, e, o);
  };
});
var Js = z('$ZodIntersection', (e, t) => {
  (C.init(e, t),
    (e._zod.parse = (n, r) => {
      let o = n.value,
        i = t.left._zod.run({ value: o, issues: [] }, r),
        s = t.right._zod.run({ value: o, issues: [] }, r);
      return i instanceof Promise || s instanceof Promise
        ? Promise.all([i, s]).then(([d, p]) => ts(n, d, p))
        : ts(n, i, s);
    }));
});
function Bn(e, t) {
  if (e === t) return { valid: !0, data: e };
  if (e instanceof Date && t instanceof Date && +e == +t) return { valid: !0, data: e };
  if (xe(e) && xe(t)) {
    let n = Object.keys(t),
      r = Object.keys(e).filter((i) => n.indexOf(i) !== -1),
      o = { ...e, ...t };
    Object.prototype.hasOwnProperty.call(o, '__proto__') && delete o.__proto__;
    for (let i of r) {
      if (i === '__proto__') continue;
      let s = Bn(e[i], t[i]);
      if (!s.valid) return { valid: !1, mergeErrorPath: [i, ...s.mergeErrorPath] };
      o[i] = s.data;
    }
    return { valid: !0, data: o };
  }
  if (Array.isArray(e) && Array.isArray(t)) {
    if (e.length !== t.length) return { valid: !1, mergeErrorPath: [] };
    let n = [];
    for (let r = 0; r < e.length; r++) {
      let o = e[r],
        i = t[r],
        s = Bn(o, i);
      if (!s.valid) return { valid: !1, mergeErrorPath: [r, ...s.mergeErrorPath] };
      n.push(s.data);
    }
    return { valid: !0, data: n };
  }
  return { valid: !1, mergeErrorPath: [] };
}
function ts(e, t, n) {
  let r = new Map(),
    o,
    i = new Map(),
    s = (p, f) => {
      let _;
      if (p.code === 'unrecognized_keys' && !p.path?.length) (o ?? (o = p), (_ = p.keys));
      else if (p.code === 'invalid_key' && p.origin === 'record' && p.path?.length === 1) {
        let x = String(p.path[0]);
        (i.has(x) || i.set(x, p), (_ = [x]));
      } else return !1;
      for (let x of _) (r.has(x) || r.set(x, {}), (r.get(x)[f] = !0));
      return !0;
    };
  for (let p of t.issues) s(p, 'l') || e.issues.push(p);
  for (let p of n.issues) s(p, 'r') || e.issues.push(p);
  let u = [...r].filter(([, p]) => p.l && p.r).map(([p]) => p);
  if (u.length) {
    let p = o ? u.filter((f) => o.keys.includes(f)) : [];
    p.length && e.issues.push({ ...o, keys: p });
    for (let f of u) !p.includes(f) && i.has(f) && e.issues.push(i.get(f));
  }
  let d = Bn(t.value, n.value);
  if (!d.valid) {
    if (oe(e)) return e;
    throw new Error(`Unmergable intersection. Error path: ${JSON.stringify(d.mergeErrorPath)}`);
  }
  return ((e.value = d.data), e);
}
var Ks = z('$ZodRecord', (e, t) => {
  C.init(e, t);
  let n = G.memoizer;
  (n?.attach(e),
    (e._zod.parse = (r, o) => {
      let i = r.value;
      if (!xe(i))
        return (r.issues.push({ expected: 'record', code: 'invalid_type', input: i, inst: e }), r);
      let s = [],
        u = t.keyType._zod.values;
      if (u && !t.partial) {
        r.value = n ? n.alloc(e, r, {}, o) : {};
        let d = new Set();
        for (let f of u)
          if (typeof f == 'string' || typeof f == 'number' || typeof f == 'symbol') {
            if ((d.add(typeof f == 'number' ? f.toString() : f), f === '__proto__')) continue;
            let _ = t.keyType._zod.run({ value: f, issues: [] }, o);
            if (_ instanceof Promise)
              throw new Error('Async schemas not supported in object keys currently');
            if (_.issues.length) {
              r.issues.push({
                code: 'invalid_key',
                origin: 'record',
                issues: _.issues.map((y) => ie(y, o, W())),
                input: f,
                path: [f],
                inst: e,
              });
              continue;
            }
            let x = _.value;
            if (x === '__proto__') continue;
            let b = t.valueType._zod.run({ value: i[f], issues: [] }, o);
            b instanceof Promise
              ? s.push(
                  b.then((y) => {
                    (y.issues.length && r.issues.push(...fe(f, y.issues)), (r.value[x] = y.value));
                  }),
                )
              : (b.issues.length && r.issues.push(...fe(f, b.issues)), (r.value[x] = b.value));
          }
        let p;
        for (let f in i)
          if (!d.has(f))
            if (t.mode === 'loose') {
              if (f === '__proto__') continue;
              r.value[f] = i[f];
            } else ((p = p ?? []), p.push(f));
        p &&
          p.length > 0 &&
          r.issues.push({ code: 'unrecognized_keys', input: i, inst: e, keys: p, continue: !0 });
      } else {
        r.value = n ? n.alloc(e, r, {}, o) : {};
        let d;
        for (let p of Reflect.ownKeys(i)) {
          if (p === '__proto__' || !Object.prototype.propertyIsEnumerable.call(i, p)) continue;
          let f = t.keyType._zod.run({ value: p, issues: [] }, o);
          if (f instanceof Promise)
            throw new Error('Async schemas not supported in object keys currently');
          if (typeof p == 'string' && tt.test(p) && f.issues.length) {
            let y = t.keyType._zod.run({ value: Number(p), issues: [] }, o);
            if (y instanceof Promise)
              throw new Error('Async schemas not supported in object keys currently');
            y.issues.length === 0 && (f = y);
          }
          if (f.issues.length) {
            t.mode === 'loose'
              ? (r.value[p] = i[p])
              : u
                ? ((d = d ?? []), d.push(p))
                : r.issues.push({
                    code: 'invalid_key',
                    origin: 'record',
                    issues: f.issues.map((y) => ie(y, o, W())),
                    input: p,
                    path: [p],
                    inst: e,
                  });
            continue;
          }
          let x = f.value;
          if (x === '__proto__') continue;
          let b = t.valueType._zod.run({ value: i[p], issues: [] }, o);
          b instanceof Promise
            ? s.push(
                b.then((y) => {
                  (y.issues.length && r.issues.push(...fe(p, y.issues)), (r.value[x] = y.value));
                }),
              )
            : (b.issues.length && r.issues.push(...fe(p, b.issues)), (r.value[x] = b.value));
        }
        d &&
          d.length > 0 &&
          r.issues.push({ code: 'unrecognized_keys', input: i, inst: e, keys: d, continue: !0 });
      }
      return s.length ? Promise.all(s).then(() => r) : r;
    }));
});
var Vs = z('$ZodEnum', (e, t) => {
    C.init(e, t);
    let n = je(t.entries),
      r = new Set(n);
    ((e._zod.values = r),
      I(e, 'pattern', (o) => {
        let i = je(o.def.entries).filter((s) => En.has(typeof s));
        return new RegExp(
          i.length ? `^(${i.map((s) => pe(s.toString())).join('|')})$` : '^[^\\s\\S]$',
        );
      }),
      (e._zod.parse = (o, i) => {
        let s = o.value;
        return (
          r.has(s) || o.issues.push({ code: 'invalid_value', values: n, input: s, inst: e }),
          o
        );
      }));
  }),
  Gs = z('$ZodLiteral', (e, t) => {
    C.init(e, t);
    let n = new Set(t.values);
    ((e._zod.values = n),
      I(e, 'pattern', (r) => {
        let o = r.def.values;
        return new RegExp(
          o.length
            ? `^(${o.map((i) => (typeof i == 'string' ? pe(i) : i ? pe(i.toString()) : String(i))).join('|')})$`
            : '^[^\\s\\S]$',
        );
      }),
      (e._zod.parse = (r, o) => {
        let i = r.value;
        return (
          n.has(i) || r.issues.push({ code: 'invalid_value', values: t.values, input: i, inst: e }),
          r
        );
      }));
  });
var Ws = z('$ZodTransform', (e, t) => {
  (C.init(e, t),
    (e._zod.optin = 'optional'),
    G.memoizer?.guard(e),
    (e._zod.parse = (n, r) => {
      if (r.direction === 'backward') throw new Me(e.constructor.name);
      let o = t.transform(n.value, n);
      if (r.async)
        return (o instanceof Promise ? o : Promise.resolve(o)).then((s) => ((n.value = s), n));
      if (o instanceof Promise) throw new se();
      return ((n.value = o), n);
    }));
});
function ns(e, t) {
  return ((e.value = t.issues.length ? void 0 : t.value), e);
}
var Gn = z('$ZodOptional', (e, t) => {
    (C.init(e, t),
      I(e, 'optin', (n) => (n.def.innerType._zod.optin === 'defaulted' ? 'defaulted' : 'optional')),
      (e._zod.optout = 'optional'),
      I(e, 'values', (n) => {
        let r = n.def.innerType._zod.values;
        return r ? new Set([...r, void 0]) : void 0;
      }),
      I(e, 'pattern', (n) => {
        let r = n.def.innerType._zod.pattern;
        return r ? new RegExp(`^(${Ge(r.source)})?$`) : void 0;
      }),
      (e._zod.parse = (n, r) => {
        if (n.value === void 0) {
          if (t.innerType._zod.optin !== 'defaulted') return n;
          let o = t.innerType._zod.run({ value: n.value, issues: [] }, r);
          return o instanceof Promise ? o.then((i) => ns(n, i)) : ns(n, o);
        }
        return t.innerType._zod.run(n, r);
      }));
  }),
  Xs = z('$ZodExactOptional', (e, t) => {
    (Gn.init(e, t),
      I(e, 'values', (n) => n.def.innerType._zod.values),
      I(e, 'pattern', (n) => n.def.innerType._zod.pattern),
      (e._zod.parse = (n, r) => t.innerType._zod.run(n, r)));
  }),
  Ys = z('$ZodNullable', (e, t) => {
    (C.init(e, t),
      I(e, 'optin', (n) => n.def.innerType._zod.optin),
      I(e, 'optout', (n) => n.def.innerType._zod.optout),
      I(e, 'pattern', (n) => {
        let r = n.def.innerType._zod.pattern;
        return r ? new RegExp(`^(${Ge(r.source)}|null)$`) : void 0;
      }),
      I(e, 'values', (n) =>
        n.def.innerType._zod.values ? new Set([...n.def.innerType._zod.values, null]) : void 0,
      ),
      (e._zod.parse = (n, r) => (n.value === null ? n : t.innerType._zod.run(n, r))));
  }),
  Qs = z('$ZodDefault', (e, t) => {
    (C.init(e, t),
      (e._zod.optin = 'defaulted'),
      I(e, 'values', (n) => n.def.innerType._zod.values),
      (e._zod.parse = (n, r) => {
        if (r.direction === 'backward') return t.innerType._zod.run(n, r);
        if (n.value === void 0) return ((n.value = t.defaultValue), n);
        let o = t.innerType._zod.run(n, r);
        return o instanceof Promise ? o.then((i) => rs(i, t)) : rs(o, t);
      }));
  });
function rs(e, t) {
  return (e.value === void 0 && (e.value = t.defaultValue), e);
}
var ec = z('$ZodPrefault', (e, t) => {
    (C.init(e, t),
      (e._zod.optin = 'defaulted'),
      I(e, 'values', (n) => n.def.innerType._zod.values),
      (e._zod.parse = (n, r) => (
        r.direction === 'backward' || (n.value === void 0 && (n.value = t.defaultValue)),
        t.innerType._zod.run(n, r)
      )));
  }),
  tc = z('$ZodNonOptional', (e, t) => {
    (C.init(e, t),
      I(e, 'values', (n) => {
        let r = n.def.innerType._zod.values;
        return r ? new Set([...r].filter((o) => o !== void 0)) : void 0;
      }),
      (e._zod.parse = (n, r) => {
        let o = t.innerType._zod.run(n, r);
        return o instanceof Promise ? o.then((i) => os(i, e)) : os(o, e);
      }));
  });
function os(e, t) {
  return (
    !e.issues.length &&
      e.value === void 0 &&
      e.issues.push({ code: 'invalid_type', expected: 'nonoptional', input: e.value, inst: t }),
    e
  );
}
function is(e, t, n, r) {
  return t.issues.length
    ? ((e.value = n.catchValue({
        ...t,
        value: e.value,
        error: { issues: t.issues.map((o) => ie(o, r, W())) },
        input: e.value,
      })),
      e)
    : ((e.value = t.value), t.memo && (e.memo = !0), e);
}
var nc = z('$ZodCatch', (e, t) => {
  (C.init(e, t),
    I(e, 'optin', (n) => (n.def.innerType._zod.optin === 'defaulted' ? 'defaulted' : 'optional')),
    I(e, 'optout', (n) => n.def.innerType._zod.optout),
    I(e, 'values', (n) => n.def.innerType._zod.values),
    (e._zod.parse = (n, r) => {
      if (r.direction === 'backward') return t.innerType._zod.run(n, r);
      let o = t.innerType._zod.run({ value: n.value, issues: [] }, r);
      return o instanceof Promise ? o.then((i) => is(n, i, t, r)) : is(n, o, t, r);
    }));
});
var Wn = z('$ZodPipe', (e, t) => {
  (C.init(e, t),
    I(e, 'values', (n) => n.def.in._zod.values),
    I(e, 'optin', (n) => n.def.in._zod.optin),
    I(e, 'optout', (n) => n.def.out._zod.optout),
    I(e, 'propValues', (n) => n.def.in._zod.propValues),
    (e._zod.parse = (n, r) => {
      if (r.direction === 'backward') {
        let i = t.out._zod.run(n, r);
        return i instanceof Promise ? i.then((s) => Ct(s, t.in, r)) : Ct(i, t.in, r);
      }
      let o = t.in._zod.run(n, r);
      return o instanceof Promise ? o.then((i) => Ct(i, t.out, r)) : Ct(o, t.out, r);
    }));
});
function Ct(e, t, n) {
  return e.issues.some((r) => r.code !== 'unrecognized_keys')
    ? ((e.aborted = !0), e)
    : t._zod.run({ value: e.value, issues: e.issues }, n);
}
var rc = z('$ZodPreprocess', (e, t) => {
    Wn.init(e, t);
  }),
  oc = z('$ZodReadonly', (e, t) => {
    (C.init(e, t),
      I(e, 'propValues', (n) => n.def.innerType._zod.propValues),
      I(e, 'values', (n) => n.def.innerType._zod.values),
      I(e, 'optin', (n) => n.def.innerType?._zod?.optin),
      I(e, 'optout', (n) => n.def.innerType?._zod?.optout),
      (e._zod.parse = (n, r) => {
        if (r.direction === 'backward') return t.innerType._zod.run(n, r);
        let o = t.innerType._zod.run(n, r);
        return o instanceof Promise ? o.then(ss) : ss(o);
      }));
  });
function ss(e) {
  return (e.memo || (e.value = Object.freeze(e.value)), e);
}
var ic = z('$ZodCustom', (e, t) => {
  (B.init(e, t),
    C.init(e, t),
    (e._zod.parse = (n, r) => n),
    (e._zod.check = (n) => {
      let r = n.value,
        o = t.fn(r);
      if (o instanceof Promise) return o.then((i) => cs(i, n, r, e));
      cs(o, n, r, e);
    }));
});
function cs(e, t, n, r) {
  if (!e) {
    let o = {
      code: 'custom',
      input: n,
      inst: r,
      path: [...(r._zod.def.path ?? [])],
      continue: !r._zod.def.abort,
    };
    (r._zod.def.params && (o.params = r._zod.def.params), t.issues.push(Ne(o)));
  }
}
var Yn = class extends Error {
    constructor() {
      (super('Cannot parse a reference cycle that closes through a transform'),
        (this.name = 'ZodCyclicError'));
    }
  },
  Qn = '~memo',
  sc = [];
function cc(e) {
  return e !== null && typeof e == 'object';
}
function Xn(e) {
  return e.map((t) => (t.path ? { ...t, path: t.path.slice() } : { ...t }));
}
var ac = new WeakMap(),
  rt = 0,
  Lt = 1,
  ot = 2;
function Ut(e, t, n) {
  let r = ac.get(e);
  if (r !== void 0) return r ? ot : rt;
  if (t.has(e)) return ot;
  t.add(e);
  let o = rt,
    i = (f) => {
      if (o !== ot && f?._zod) {
        let _ = Ut(f, t, n);
        _ > o && (o = _);
      }
    },
    s = (f, _) => {
      let x = rt;
      for (let b of Reflect.ownKeys(f)) {
        let y = Object.getOwnPropertyDescriptor(f, b);
        if (_ && !y.enumerable) continue;
        let v = y.get ? Lt : y.value?._zod ? Ut(y.value, t, n) : rt;
        v > x && (x = v);
      }
      return x;
    },
    u = (f) => {
      f > o && (o = f);
    },
    d = e._zod.def,
    p = d.type;
  switch (p) {
    case 'object': {
      let f = We(d);
      (u(f ? s(f, !0) : Lt), i(d.catchall));
      break;
    }
    case 'array':
      i(d.element);
      break;
    case 'tuple':
      for (let f of d.items) i(f);
      i(d.rest);
      break;
    case 'record':
    case 'map':
      (i(d.keyType), i(d.valueType));
      break;
    case 'set':
      i(d.valueType);
      break;
    case 'union':
      for (let f of d.options) i(f);
      break;
    case 'intersection':
      (i(d.left), i(d.right));
      break;
    case 'optional':
    case 'nullable':
    case 'default':
    case 'prefault':
    case 'catch':
    case 'readonly':
    case 'nonoptional':
    case 'promise':
    case 'success':
      i(d.innerType);
      break;
    case 'pipe':
      (i(d.in), i(d.out));
      break;
    case 'function':
      (i(d.input), i(d.output));
      break;
    case 'lazy': {
      let f = d._cachedInner ?? (n ? e._zod.innerType : void 0);
      u(f ? Ut(f, t, !1) : Lt);
      break;
    }
    case 'template_literal':
    case 'string':
    case 'number':
    case 'int':
    case 'boolean':
    case 'bigint':
    case 'symbol':
    case 'undefined':
    case 'null':
    case 'void':
    case 'never':
    case 'any':
    case 'unknown':
    case 'date':
    case 'nan':
    case 'enum':
    case 'literal':
    case 'file':
    case 'transform':
    case 'custom':
      break;
    default:
      for (let f in d) {
        let _ = Object.getOwnPropertyDescriptor(d, f);
        if (!_ || _.get) continue;
        let x = _.value;
        if (!(!x || typeof x != 'object')) {
          if (x._zod) i(x);
          else if (Array.isArray(x)) for (let b of x) i(b);
        }
      }
  }
  return (t.delete(e), dd(e, o));
}
function dd(e, t) {
  return (t !== Lt && ac.set(e, t === ot), t);
}
function pd(e, t) {
  let n = e.buckets.get(t);
  return (n || ((n = new WeakMap()), e.buckets.set(t, n)), n);
}
var Mt,
  Dt = [],
  fd = {
    alloc(e, t, n) {
      let r = Mt;
      if (!r) return n;
      Mt = void 0;
      let o = { value: n, issues: null };
      return (r.set(t.value, o), Dt.push(o), n);
    },
    guard(e) {
      var t;
      ((t = e._zod).deferred ?? (t.deferred = []),
        e._zod.deferred.push(() => {
          let n = e._zod.parse,
            r = (o, i) => {
              if (i.direction !== 'backward' && hd(i, o.value)) throw new Yn();
              return n(o, i);
            };
          ((e._zod.parse = r), e._zod.run === n && (e._zod.run = r));
        }));
    },
    attach(e) {
      var t;
      let n,
        r = !1,
        o,
        i;
      ((t = e._zod).deferred ?? (t.deferred = []),
        e._zod.deferred.push(() => {
          let s = e._zod.parse,
            u = (d, p) => {
              if (n === void 0) {
                let E = Ut(e, new Set(), !1);
                if (E === rt)
                  return ((e._zod.parse = s), e._zod.run === u && (e._zod.run = s), s(d, p));
                E === ot || r ? (n = !0) : (r = !0);
              }
              let f = d.value;
              if (!cc(f)) return s(d, p);
              let _ = p[Qn];
              _ || ((_ = { buckets: new WeakMap(), backEdges: void 0 }), (p[Qn] = _));
              let x;
              o === p ? (x = i) : ((x = pd(_, e)), (o = p), (i = x));
              let b = x.get(f);
              if (b)
                return (
                  (d.value = b.value),
                  b.issues
                    ? b.issues.length && d.issues.push(...Xn(b.issues))
                    : ((d.memo = !0),
                      _.backEdges ?? (_.backEdges = new WeakSet()),
                      _.backEdges.add(b.value)),
                  d
                );
              Mt = x;
              let y = Dt.length,
                v = s(d, p);
              Mt = void 0;
              let w = Dt.length > y ? Dt.pop() : void 0;
              return v instanceof Promise
                ? v.then((E) => (w && (w.issues = E.issues.length ? Xn(E.issues) : sc), E))
                : (w && (w.issues = v.issues.length ? Xn(v.issues) : sc), v);
            };
          ((e._zod.parse = u), e._zod.run === s && (e._zod.run = u));
        }));
    },
  };
function er() {
  return fd;
}
function hd(e, t) {
  let n = e[Qn]?.backEdges;
  return n !== void 0 && cc(t) && n.has(t);
}
var md = () => {
  let e = {
    string: { unit: 'characters', verb: 'to have' },
    file: { unit: 'bytes', verb: 'to have' },
    array: { unit: 'items', verb: 'to have' },
    set: { unit: 'items', verb: 'to have' },
    map: { unit: 'entries', verb: 'to have' },
  };
  function t(i) {
    return e[i] ?? null;
  }
  let n = {
      regex: 'input',
      email: 'email address',
      url: 'URL',
      emoji: 'emoji',
      uuid: 'UUID',
      uuidv4: 'UUIDv4',
      uuidv6: 'UUIDv6',
      nanoid: 'nanoid',
      guid: 'GUID',
      cuid: 'cuid',
      cuid2: 'cuid2',
      ulid: 'ULID',
      xid: 'XID',
      ksuid: 'KSUID',
      datetime: 'ISO datetime',
      date: 'ISO date',
      time: 'ISO time',
      duration: 'ISO duration',
      ipv4: 'IPv4 address',
      ipv6: 'IPv6 address',
      mac: 'MAC address',
      cidrv4: 'IPv4 range',
      cidrv6: 'IPv6 range',
      base64: 'base64-encoded string',
      base64url: 'base64url-encoded string',
      json_string: 'JSON string',
      e164: 'E.164 number',
      currency_code: 'currency code',
      credit_card: 'credit card number',
      iban: 'IBAN',
      jwt: 'JWT',
      template_literal: 'input',
    },
    r = { nan: 'NaN' };
  function o(i, s) {
    return i === 'number' && typeof s == 'number' && !Number.isFinite(s) ? String(s) : (r[i] ?? i);
  }
  return (i) => {
    switch (i.code) {
      case 'invalid_type': {
        let s = o(i.expected),
          u = In(i.input),
          d = o(u, i.input);
        return `Invalid input: expected ${s}, received ${d}`;
      }
      case 'invalid_value':
        return i.values.length === 1
          ? `Invalid input: expected ${yt(i.values[0])}`
          : `Invalid option: expected one of ${bt(i.values, '|')}`;
      case 'too_big': {
        let s = i.exact ? 'exactly ' : i.inclusive ? '<=' : '<',
          u = t(i.origin);
        return u
          ? `Too big: expected ${i.origin ?? 'value'} to have ${s}${i.maximum.toString()} ${u.unit ?? 'elements'}`
          : `Too big: expected ${i.origin ?? 'value'} to be ${s}${i.maximum.toString()}`;
      }
      case 'too_small': {
        let s = i.exact ? 'exactly ' : i.inclusive ? '>=' : '>',
          u = t(i.origin);
        return u
          ? `Too small: expected ${i.origin} to have ${s}${i.minimum.toString()} ${u.unit}`
          : `Too small: expected ${i.origin} to be ${s}${i.minimum.toString()}`;
      }
      case 'invalid_format': {
        let s = i;
        return s.format === 'starts_with'
          ? `Invalid string: must start with "${s.prefix}"`
          : s.format === 'ends_with'
            ? `Invalid string: must end with "${s.suffix}"`
            : s.format === 'includes'
              ? `Invalid string: must include "${s.includes}"`
              : s.format === 'regex'
                ? `Invalid string: must match pattern ${s.pattern}`
                : `Invalid ${n[s.format] ?? i.format}`;
      }
      case 'not_multiple_of':
        return `Invalid number: must be a multiple of ${i.divisor}`;
      case 'unrecognized_keys':
        return `Unrecognized key${i.keys.length > 1 ? 's' : ''}: ${bt(i.keys, ', ')}`;
      case 'invalid_key':
        return `Invalid key in ${i.origin}`;
      case 'invalid_union':
        return i.options && Array.isArray(i.options) && i.options.length > 0
          ? `Invalid discriminator value. Expected ${i.options.map((u) => `'${u}'`).join(' | ')}`
          : i.inclusive === !1
            ? 'Invalid input: more than one option matched'
            : 'Invalid input';
      case 'invalid_element':
        return `Invalid value in ${i.origin}`;
      default:
        return 'Invalid input';
    }
  };
};
function uc() {
  return { localeError: md() };
}
var lc;
var tr = class {
  constructor() {
    ((this._map = new WeakMap()), (this._idmap = new Map()));
  }
  add(t, ...n) {
    let r = n[0];
    return (
      this._map.set(t, r),
      r && typeof r == 'object' && 'id' in r && this._idmap.set(r.id, t),
      this
    );
  }
  clear() {
    return ((this._map = new WeakMap()), (this._idmap = new Map()), this);
  }
  remove(t) {
    let n = this._map.get(t);
    return (
      n && typeof n == 'object' && 'id' in n && this._idmap.delete(n.id),
      this._map.delete(t),
      this
    );
  }
  get(t) {
    let n = t._zod.parent;
    if (n) {
      let r = { ...(this.get(n) ?? {}) };
      delete r.id;
      let o = { ...r, ...this._map.get(t) };
      return Object.keys(o).length ? o : void 0;
    }
    return this._map.get(t);
  }
  has(t) {
    return this._map.has(t);
  }
};
function dc() {
  return new tr();
}
(lc = globalThis).__zod_globalRegistry ?? (lc.__zod_globalRegistry = dc());
var ye = globalThis.__zod_globalRegistry;
function pc(e) {
  return (e.checks && (e.checks = [...e.checks]), e);
}
function fc(e, t) {
  return new e(pc({ type: 'string', ...k(t) }));
}
function hc(e, t) {
  return new e({ type: 'string', format: 'email', check: 'string_format', abort: !1, ...k(t) });
}
function mc(e, t) {
  return new e({ type: 'string', format: 'guid', check: 'string_format', abort: !1, ...k(t) });
}
function zc(e, t) {
  return new e({ type: 'string', format: 'uuid', check: 'string_format', abort: !1, ...k(t) });
}
function gc(e, t) {
  return new e({
    type: 'string',
    format: 'uuid',
    check: 'string_format',
    abort: !1,
    version: 'v4',
    ...k(t),
  });
}
function _c(e, t) {
  return new e({
    type: 'string',
    format: 'uuid',
    check: 'string_format',
    abort: !1,
    version: 'v6',
    ...k(t),
  });
}
function bc(e, t) {
  return new e({
    type: 'string',
    format: 'uuid',
    check: 'string_format',
    abort: !1,
    version: 'v7',
    ...k(t),
  });
}
function nr(e, t) {
  return new e({ type: 'string', format: 'url', check: 'string_format', abort: !1, ...k(t) });
}
function xc(e, t) {
  return new e({ type: 'string', format: 'emoji', check: 'string_format', abort: !1, ...k(t) });
}
function yc(e, t) {
  return new e({ type: 'string', format: 'nanoid', check: 'string_format', abort: !1, ...k(t) });
}
function wc(e, t) {
  return new e({ type: 'string', format: 'cuid', check: 'string_format', abort: !1, ...k(t) });
}
function vc(e, t) {
  return new e({ type: 'string', format: 'cuid2', check: 'string_format', abort: !1, ...k(t) });
}
function kc(e, t) {
  return new e({ type: 'string', format: 'ulid', check: 'string_format', abort: !1, ...k(t) });
}
function Sc(e, t) {
  return new e({ type: 'string', format: 'xid', check: 'string_format', abort: !1, ...k(t) });
}
function $c(e, t) {
  return new e({ type: 'string', format: 'ksuid', check: 'string_format', abort: !1, ...k(t) });
}
function Ec(e, t) {
  return new e({ type: 'string', format: 'ipv4', check: 'string_format', abort: !1, ...k(t) });
}
function Pc(e, t) {
  return new e({ type: 'string', format: 'ipv6', check: 'string_format', abort: !1, ...k(t) });
}
function Oc(e, t) {
  return new e({ type: 'string', format: 'cidrv4', check: 'string_format', abort: !1, ...k(t) });
}
function Ic(e, t) {
  return new e({ type: 'string', format: 'cidrv6', check: 'string_format', abort: !1, ...k(t) });
}
function Zc(e, t) {
  return new e({ type: 'string', format: 'base64', check: 'string_format', abort: !1, ...k(t) });
}
function Rc(e, t) {
  return new e({ type: 'string', format: 'base64url', check: 'string_format', abort: !1, ...k(t) });
}
function Cc(e, t) {
  return new e({ type: 'string', format: 'e164', check: 'string_format', abort: !1, ...k(t) });
}
function Tc(e, t) {
  return new e({ type: 'string', format: 'jwt', check: 'string_format', abort: !1, ...k(t) });
}
function jc(e, t) {
  return new e({
    type: 'string',
    format: 'datetime',
    check: 'string_format',
    offset: !1,
    local: !1,
    precision: null,
    ...k(t),
  });
}
function Ac(e, t) {
  return new e({ type: 'string', format: 'date', check: 'string_format', ...k(t) });
}
function Nc(e, t) {
  return new e({
    type: 'string',
    format: 'time',
    check: 'string_format',
    precision: null,
    ...k(t),
  });
}
function Mc(e, t) {
  return new e({ type: 'string', format: 'duration', check: 'string_format', ...k(t) });
}
function Dc(e, t) {
  return new e(pc({ type: 'number', checks: [], ...k(t) }));
}
function Lc(e, t) {
  return new e({ type: 'number', check: 'number_format', abort: !1, format: 'safeint', ...k(t) });
}
function Uc(e, t) {
  return new e({ type: 'boolean', ...k(t) });
}
function qc(e, t) {
  return new e({ type: 'null', ...k(t) });
}
function Fc(e) {
  return new e({ type: 'unknown' });
}
function Hc(e, t) {
  return new e({ type: 'never', ...k(t) });
}
function qt(e, t) {
  return new Fn({ check: 'less_than', ...k(t), value: e, inclusive: !1 });
}
function it(e, t) {
  return new Fn({ check: 'less_than', ...k(t), value: e, inclusive: !0 });
}
function Ft(e, t) {
  return new Hn({ check: 'greater_than', ...k(t), value: e, inclusive: !1 });
}
function st(e, t) {
  return new Hn({ check: 'greater_than', ...k(t), value: e, inclusive: !0 });
}
function Ht(e, t) {
  return new Mi({ check: 'multiple_of', ...k(t), value: e });
}
function Bt(e, t) {
  return new Li({ check: 'max_length', ...k(t), maximum: e });
}
function Le(e, t) {
  return new Ui({ check: 'min_length', ...k(t), minimum: e });
}
function Jt(e, t) {
  return new qi({ check: 'length_equals', ...k(t), length: e });
}
function rr(e, t) {
  return new Fi({ check: 'string_format', format: 'regex', ...k(t), pattern: e });
}
function or(e) {
  return new Hi({ check: 'string_format', format: 'lowercase', ...k(e) });
}
function ir(e) {
  return new Bi({ check: 'string_format', format: 'uppercase', ...k(e) });
}
function sr(e, t) {
  return new Ji({ check: 'string_format', format: 'includes', ...k(t), includes: e });
}
function cr(e, t) {
  return new Ki({ check: 'string_format', format: 'starts_with', ...k(t), prefix: e });
}
function ar(e, t) {
  return new Vi({ check: 'string_format', format: 'ends_with', ...k(t), suffix: e });
}
function we(e) {
  return new Gi({ check: 'overwrite', tx: e });
}
function ur(e) {
  return we((t) => t.normalize(e));
}
function lr() {
  return we((e) => e.trim());
}
function dr() {
  return we((e) => e.toLowerCase());
}
function pr() {
  return we((e) => e.toUpperCase());
}
function fr() {
  return we((e) => Sn(e));
}
function Bc(e, t, n) {
  return new e({ type: 'array', element: t, ...k(n) });
}
function Jc(e, t, n) {
  return new e({ type: 'custom', check: 'custom', fn: t, ...k(n) });
}
function Kc(e, t) {
  let n = zd(
    (r) => (
      (r.addIssue = (o) => {
        if (typeof o == 'string') r.issues.push(Ne(o, r.value, n._zod.def));
        else {
          let i = o;
          (i.fatal && (i.continue = !1),
            i.code ?? (i.code = 'custom'),
            'input' in i || (i.input = r.value),
            i.inst ?? (i.inst = n),
            i.continue ?? (i.continue = !n._zod.def.abort),
            r.issues.push(Ne(i)));
        }
      }),
      e(r.value, r)
    ),
    t,
  );
  return n;
}
function zd(e, t) {
  let n = new B({ check: 'custom', ...k(t) });
  return ((n._zod.check = e), n);
}
function ct(e, ...t) {
  for (let n of t)
    for (let r of Reflect.ownKeys(n))
      Object.prototype.propertyIsEnumerable.call(n, r) && Q(e, r, n[r]);
  return e;
}
function mr(e) {
  let t = e?.target ?? 'draft-2020-12';
  return (
    t === 'draft-4' && (t = 'draft-04'),
    t === 'draft-7' && (t = 'draft-07'),
    {
      processors: e.processors ?? {},
      metadataRegistry: e?.metadata ?? ye,
      target: t,
      unrepresentable: e?.unrepresentable ?? 'throw',
      override: e?.override ?? (() => {}),
      io: e?.io ?? 'output',
      counter: 0,
      seen: new Map(),
      sharedDefsExtractedFor: void 0,
      sharedEmitDoneFor: void 0,
      cycles: e?.cycles ?? 'ref',
      reused: e?.reused ?? 'inline',
      intersections: [],
      deferred: [],
      external: e?.external ?? void 0,
    }
  );
}
function he(e, t, n, r, o) {
  let i =
    typeof t.unrepresentable == 'function'
      ? t.unrepresentable({ zodSchema: e, path: r.path, message: o })
      : t.unrepresentable;
  if (i === 'any') return !1;
  if (i === void 0 || i === 'throw') throw new Error(o);
  return (Object.assign(n, i), !0);
}
function U(e, t, n = { path: [], schemaPath: [] }) {
  var r;
  let o = e._zod.def,
    i = t.seen.get(e);
  if (i) return (i.count++, n.schemaPath.includes(e) && (i.cycle = n.path), i.schema);
  let s = { schema: {}, count: 1, cycle: void 0, path: n.path };
  (t.seen.set(e, s), (t.sharedDefsExtractedFor = void 0), (t.sharedEmitDoneFor = void 0));
  let u = e._zod.toJSONSchema?.();
  if (u) s.schema = u;
  else {
    let f = { ...n, schemaPath: [...n.schemaPath, e], path: n.path };
    if (e._zod.processJSONSchema) e._zod.processJSONSchema(t, s.schema, f);
    else {
      let x = s.schema,
        b = t.processors[o.type];
      if (!b) throw new Error(`[toJSONSchema]: Non-representable type encountered: ${o.type}`);
      b(e, t, x, f);
    }
    let _ = e._zod.parent;
    _ && (s.ref || (s.ref = _), U(_, t, f), (t.seen.get(_).isParent = !0));
  }
  let d = t.metadataRegistry.get(e);
  return (
    d && ct(s.schema, d),
    t.io === 'input' && K(e) && (delete s.schema.examples, delete s.schema.default),
    t.io === 'input' &&
      '_prefault' in s.schema &&
      ((r = s.schema).default ?? (r.default = s.schema._prefault)),
    delete s.schema._prefault,
    t.seen.get(e).schema
  );
}
function Vc(e) {
  return e.replace(/~/g, '~0').replace(/\//g, '~1');
}
function zr(e, t) {
  let n = e.seen.get(t);
  if (!n) throw new Error('Unprocessed schema. This is a bug in Zod.');
  if (e.external && e.sharedDefsExtractedFor === e.external) return;
  let r = new Map();
  for (let s of e.seen.entries()) {
    let u = e.metadataRegistry.get(s[0])?.id;
    if (u) {
      let d = r.get(u);
      if (d && d !== s[0])
        throw new Error(
          `Duplicate schema id "${u}" detected during JSON Schema conversion. Two different schemas cannot share the same id when converted together.`,
        );
      r.set(u, s[0]);
    }
  }
  let o = (s) => {
      let u = e.target === 'draft-2020-12' ? '$defs' : 'definitions';
      if (e.external) {
        let _ = e.external.registry.get(s[0])?.id,
          x = e.external.uri ?? ((y) => y);
        if (_) return { ref: x(_) };
        let b = s[1].defId ?? s[1].schema.id ?? `schema${e.counter++}`;
        return ((s[1].defId = b), { defId: b, ref: `${x('__shared')}#/${u}/${Vc(b)}` });
      }
      let d = '#',
        p = `${d}/${u}/`;
      if (s[1] === n && !s[1].schema.id) return { ref: d };
      let f = s[1].schema.id ?? `__schema${e.counter++}`;
      return { defId: f, ref: p + Vc(f) };
    },
    i = (s) => {
      if (s[1].schema.$ref) return;
      let u = s[1],
        { ref: d, defId: p } = o(s);
      ((u.def = { ...u.schema }), p && (u.defId = p));
      let f = u.schema;
      for (let _ in f) delete f[_];
      f.$ref = d;
    };
  if (e.cycles === 'throw')
    for (let s of e.seen.entries()) {
      let u = s[1];
      if (u.cycle)
        throw new Error(`Cycle detected: #/${u.cycle?.join('/')}/<root>

Set the \`cycles\` parameter to \`"ref"\` to resolve cyclical schemas with defs.`);
    }
  for (let s of e.seen.entries()) {
    let u = s[1];
    if (t === s[0]) {
      i(s);
      continue;
    }
    if (e.external) {
      let p = e.external.registry.get(s[0])?.id;
      if (t !== s[0] && p) {
        i(s);
        continue;
      }
    }
    if (e.metadataRegistry.get(s[0])?.id) {
      i(s);
      continue;
    }
    if (u.cycle) {
      i(s);
      continue;
    }
    u.count > 1 && e.reused === 'ref' && i(s);
  }
  e.external && (e.sharedDefsExtractedFor = e.external);
}
function Xc(e) {
  let t = e.anyOf;
  if (!Array.isArray(t) || t.length === 0 || e.type !== void 0) return;
  let n = [];
  for (let r of t) {
    if (!r || typeof r != 'object') return;
    Xc(r);
    let o = Object.keys(r);
    if (o.length !== 1 || o[0] !== 'type') return;
    let i = r.type;
    for (let s of Array.isArray(i) ? i : [i]) {
      if (typeof s != 'string') return;
      n.includes(s) || n.push(s);
    }
  }
  (delete e.anyOf, (e.type = n.length === 1 ? n[0] : n));
}
var Yc = new Set(['type', 'properties', 'required', 'additionalProperties']),
  Gc = ['oneOf', 'anyOf'];
function Wc(e) {
  let t = e.additionalProperties;
  return t === void 0 || t === !1 || typeof t != 'object' || t === null
    ? null
    : Object.keys(t).length
      ? t
      : null;
}
function hr(e) {
  let t = [];
  for (let i of e) {
    if (typeof i != 'object' || i.type !== 'object') return null;
    for (let s in i) if (!Yc.has(s)) return null;
    t.push(i);
  }
  let n = {},
    r = new Set();
  for (let i of t) {
    for (let s in i.properties) {
      if (Object.prototype.hasOwnProperty.call(n, s)) continue;
      let u = [];
      for (let p of t) {
        let f = p.properties?.[s] ?? Wc(p);
        f != null && (u.some((_) => JSON.stringify(_) === JSON.stringify(f)) || u.push(f));
      }
      let d = u.length === 1 ? u[0] : (hr(u) ?? { allOf: u });
      Q(n, s, d);
    }
    for (let s of i.required ?? []) r.add(s);
  }
  let o = { type: 'object', properties: n };
  if ((r.size && (o.required = [...r]), t.every((i) => i.additionalProperties === !1)))
    o.additionalProperties = !1;
  else {
    let i = [];
    for (let s of t) {
      let u = Wc(s);
      u && !i.some((d) => JSON.stringify(d) === JSON.stringify(u)) && i.push(u);
    }
    i.length === 1
      ? (o.additionalProperties = i[0])
      : i.length > 1 && (o.additionalProperties = { allOf: i });
  }
  return o;
}
function gd(e) {
  let t = e.allOf;
  if (!Array.isArray(t) || t.length < 2) return;
  for (let o of Yc) if (o in e) return;
  let n = t.filter((o) => Gc.some((i) => Array.isArray(o[i]))),
    r = null;
  if (!n.length) r = hr(t);
  else {
    let o = n[0],
      i = Gc.find((d) => Array.isArray(o[d]));
    if (Object.keys(o).length !== 1) return;
    let s = t.filter((d) => d !== o),
      u = o[i].map((d) => hr([...s, d]));
    if (u.some((d) => !d)) return;
    r = { [i]: u };
  }
  r && (delete e.allOf, ct(e, r));
}
function gr(e, t) {
  let n = e.seen.get(t);
  if (!n) throw new Error('Unprocessed schema. This is a bug in Zod.');
  let r = (u) => {
    let d = e.seen.get(u);
    if (d.ref === null) return;
    let p = d.def ?? d.schema,
      f = { ...p },
      _ = d.ref;
    if (((d.ref = null), _)) {
      r(_);
      let b = e.seen.get(_),
        y = b.schema;
      if (
        (y.$ref &&
        (e.target === 'draft-07' || e.target === 'draft-04' || e.target === 'openapi-3.0')
          ? ((p.allOf = p.allOf ?? []), p.allOf.push(y))
          : ct(p, y),
        ct(p, f),
        u._zod.parent === _)
      )
        for (let w in p) w === '$ref' || w === 'allOf' || w in f || delete p[w];
      if (y.$ref && b.def)
        for (let w in p)
          w === '$ref' ||
            w === 'allOf' ||
            (w in b.def && JSON.stringify(p[w]) === JSON.stringify(b.def[w]) && delete p[w]);
    }
    let x = u._zod.parent;
    if (x && x !== _) {
      r(x);
      let b = e.seen.get(x);
      if (b?.schema.$ref && ((p.$ref = b.schema.$ref), b.def))
        for (let y in p)
          y === '$ref' ||
            y === 'allOf' ||
            (y in b.def && JSON.stringify(p[y]) === JSON.stringify(b.def[y]) && delete p[y]);
    }
    e.override({ zodSchema: u, jsonSchema: p, path: d.path ?? [] });
  };
  if (!e.external || e.sharedEmitDoneFor !== e.external) {
    for (let u of [...e.seen.entries()].reverse()) r(u[0]);
    if (e.target !== 'openapi-3.0') for (let u of e.seen.entries()) Xc(u[1].def ?? u[1].schema);
    for (let u of e.deferred) u();
    if (e.intersections.length) {
      let u = new Map();
      for (let d of e.seen.values())
        for (let p of [d.schema, d.def]) {
          let f = p?.allOf;
          if (!Array.isArray(f)) continue;
          let _ = u.get(f);
          _ ? _.push(p) : u.set(f, [p]);
        }
      for (let d of e.intersections) for (let p of u.get(d) ?? []) gd(p);
    }
  }
  let o = {};
  if (
    (e.target === 'draft-2020-12'
      ? (o.$schema = 'https://json-schema.org/draft/2020-12/schema')
      : e.target === 'draft-07'
        ? (o.$schema = 'http://json-schema.org/draft-07/schema#')
        : e.target === 'draft-04'
          ? (o.$schema = 'http://json-schema.org/draft-04/schema#')
          : e.target,
    e.external?.uri)
  ) {
    let u = e.external.registry.get(t)?.id;
    if (!u) throw new Error('Schema is missing an `id` property');
    o.$id = e.external.uri(u);
  }
  ct(o, n.defId ? n.schema : (n.def ?? n.schema));
  let i = e.metadataRegistry.get(t)?.id;
  i !== void 0 && o.id === i && delete o.id;
  let s = e.external?.defs ?? {};
  if (!e.external || e.sharedEmitDoneFor !== e.external)
    for (let u of e.seen.entries()) {
      let d = u[1];
      d.def && d.defId && (d.def.id === d.defId && delete d.def.id, Q(s, d.defId, d.def));
    }
  (e.external && (e.sharedEmitDoneFor = e.external),
    e.external ||
      (Object.keys(s).length > 0 &&
        (e.target === 'draft-2020-12' ? (o.$defs = s) : (o.definitions = s))));
  try {
    let u = JSON.parse(JSON.stringify(o));
    return (
      Object.defineProperty(u, '~standard', {
        value: {
          ...t['~standard'],
          jsonSchema: {
            input: at(t, 'input', e.processors),
            output: at(t, 'output', e.processors),
          },
        },
        enumerable: !1,
        writable: !1,
      }),
      u
    );
  } catch {
    throw new Error('Error converting schema to JSON.');
  }
}
function K(e, t) {
  let n = t ?? { seen: new Set() };
  if (n.seen.has(e)) return !1;
  n.seen.add(e);
  let r = e._zod.def;
  if (r.type === 'transform') return !0;
  if (r.type === 'array') return K(r.element, n);
  if (r.type === 'set') return K(r.valueType, n);
  if (r.type === 'lazy') return K(r.getter(), n);
  if (
    r.type === 'promise' ||
    r.type === 'optional' ||
    r.type === 'nonoptional' ||
    r.type === 'nullable' ||
    r.type === 'readonly' ||
    r.type === 'default' ||
    r.type === 'prefault' ||
    r.type === 'catch'
  )
    return K(r.innerType, n);
  if (r.type === 'intersection') return K(r.left, n) || K(r.right, n);
  if (r.type === 'record' || r.type === 'map') return K(r.keyType, n) || K(r.valueType, n);
  if (r.type === 'pipe') return e._zod.traits.has('$ZodCodec') ? !0 : K(r.in, n) || K(r.out, n);
  if (r.type === 'object') {
    for (let o in r.shape) if (K(r.shape[o], n)) return !0;
    return !1;
  }
  if (r.type === 'union') {
    for (let o of r.options) if (K(o, n)) return !0;
    return !1;
  }
  if (r.type === 'tuple') {
    for (let o of r.items) if (K(o, n)) return !0;
    return !!(r.rest && K(r.rest, n));
  }
  return !1;
}
var Qc =
    (e, t = {}) =>
    (n) => {
      let r = mr({ ...n, processors: t });
      return (U(e, r), zr(r, e), gr(r, e));
    },
  at =
    (e, t, n = {}) =>
    (r) => {
      let { libraryOptions: o, target: i } = r ?? {},
        s = mr({ ...(o ?? {}), target: i, io: t, processors: n });
      return (U(e, s), zr(s, e), gr(s, e));
    };
var Ue = (e, t, n) => {
    (e[t] === void 0 || n > e[t]) && (e[t] = n);
  },
  qe = (e, t, n) => {
    (e[t] === void 0 || n < e[t]) && (e[t] = n);
  },
  ea = (e, t) => {
    (Ue(e, 'minimum', t), qe(e, 'maximum', t));
  },
  oa = (e, t) => {
    (e.multipleOf ?? (e.multipleOf = []), e.multipleOf.includes(t) || e.multipleOf.push(t));
  },
  ia = (e, t) => {
    (e.patterns ?? (e.patterns = new Set()), e.patterns.add(t));
  },
  sa = (e, t) => {
    e.mime = e.mime ? e.mime.filter((n) => t.includes(n)) : [...t];
  },
  ca = (e, t) => {
    ((e.format = t), t.includes('int') && (e.isInt = !0));
  },
  ta = (e, t) => Ue(e, 'minimum', t.minimum),
  na = (e, t) => qe(e, 'maximum', t.maximum),
  ra = (e) => (t, n) => {
    ca(t, n.format);
    let [r, o] = e[n.format];
    (Ue(t, 'minimum', r), qe(t, 'maximum', o));
  },
  _d = {
    greater_than: (e, t) => Ue(e, t.inclusive ? 'minimum' : 'exclusiveMinimum', t.value),
    less_than: (e, t) => qe(e, t.inclusive ? 'maximum' : 'exclusiveMaximum', t.value),
    multiple_of: (e, t) => oa(e, t.value),
    number_format: ra(Xe),
    bigint_format: ra(wt),
    min_length: ta,
    max_length: na,
    length_equals: (e, t) => ea(e, t.length),
    min_size: ta,
    max_size: na,
    size_equals: (e, t) => ea(e, t.size),
    string_format: (e, t) => {
      (ca(e, t.format),
        t.pattern && ia(e, t.pattern),
        (t.format === 'base64' || t.format === 'base64url') && (e.contentEncoding = t.format),
        (t.local || t.precision === -1) && (e.laxFormat = !0));
    },
    mime_type: (e, t) => sa(e, t.mime),
  };
function te(e) {
  let t = {},
    n = e._zod.def,
    r = e._zod.traits.has('$ZodCheck') ? [e, ...(n.checks ?? [])] : (n.checks ?? []);
  for (let i of r) _d[i._zod.def.check]?.(t, i._zod.def);
  let o = e._zod.bag;
  (o.minimum !== void 0 && Ue(t, 'minimum', o.minimum),
    o.exclusiveMinimum !== void 0 && Ue(t, 'exclusiveMinimum', o.exclusiveMinimum),
    o.maximum !== void 0 && qe(t, 'maximum', o.maximum),
    o.exclusiveMaximum !== void 0 && qe(t, 'exclusiveMaximum', o.exclusiveMaximum),
    o.multipleOf !== void 0 && oa(t, o.multipleOf),
    o.format !== void 0 &&
      (t.format ?? (t.format = o.format), o.format.includes('int') && (t.isInt = !0)),
    o.mime && sa(t, o.mime));
  for (let i of o.patterns ?? []) ia(t, i);
  return t;
}
var bd = { guid: 'uuid', url: 'uri', datetime: 'date-time', json_string: 'json-string', regex: '' },
  xd = new Map([
    [Kn, Si],
    [Nt, $i],
  ]),
  aa = (e) => xd.get(e) ?? e,
  ua = (e, t, n, r) => {
    let o = n;
    o.type = 'string';
    let {
      minimum: i,
      maximum: s,
      format: u,
      patterns: d,
      contentEncoding: p,
      laxFormat: f,
    } = te(e);
    if (
      (typeof i == 'number' && (o.minLength = i),
      typeof s == 'number' && (o.maxLength = s),
      u &&
        ((o.format = bd[u] ?? u),
        o.format === '' && delete o.format,
        (u === 'time' || f) && delete o.format),
      p && (o.contentEncoding = p),
      d && d.size > 0)
    ) {
      let _ = [...d].map(aa);
      _.length === 1
        ? (o.pattern = _[0].source)
        : _.length > 1 &&
          (o.allOf = [
            ..._.map((x) => ({
              ...(t.target === 'draft-07' || t.target === 'draft-04' || t.target === 'openapi-3.0'
                ? { type: 'string' }
                : {}),
              pattern: x.source,
            })),
          ]);
    }
  },
  la = (e, t, n, r) => {
    let o = n,
      {
        minimum: i,
        maximum: s,
        multipleOf: u,
        exclusiveMaximum: d,
        exclusiveMinimum: p,
        isInt: f,
      } = te(e);
    o.type = f ? 'integer' : 'number';
    let _ = typeof p == 'number' && p >= (i ?? Number.NEGATIVE_INFINITY),
      x = typeof d == 'number' && d <= (s ?? Number.POSITIVE_INFINITY),
      b = t.target === 'draft-04' || t.target === 'openapi-3.0';
    if (
      (_
        ? b
          ? ((o.minimum = p), (o.exclusiveMinimum = !0))
          : (o.exclusiveMinimum = p)
        : typeof i == 'number' && (o.minimum = i),
      x
        ? b
          ? ((o.maximum = d), (o.exclusiveMaximum = !0))
          : (o.exclusiveMaximum = d)
        : typeof s == 'number' && (o.maximum = s),
      u)
    ) {
      let y = new Set();
      for (let E of u)
        Number.isFinite(E) && E !== 0
          ? y.add(Math.abs(E))
          : he(e, t, o, r, `A multipleOf divisor of ${E} cannot be represented in JSON Schema`);
      let [v, ...w] = y;
      (v !== void 0 && (o.multipleOf = v),
        w.length && (o.allOf = [...(o.allOf ?? []), ...w.map((E) => ({ multipleOf: E }))]));
    }
  },
  da = (e, t, n, r) => {
    n.type = 'boolean';
  };
var pa = (e, t, n, r) => {
  t.target === 'openapi-3.0'
    ? ((n.type = 'string'), (n.nullable = !0), (n.enum = [null]))
    : (n.type = 'null');
};
var fa = (e, t, n, r) => {
  n.not = {};
};
var ha = (e, t, n, r) => {};
var ma = (e, t, n, r) => {
    let o = e._zod.def,
      i = je(o.entries);
    if (i.length === 0) {
      n.not = {};
      return;
    }
    (i.every((s) => typeof s == 'number') && (n.type = 'number'),
      i.every((s) => typeof s == 'string') && (n.type = 'string'),
      (n.enum = i));
  },
  za = (e, t, n, r) => {
    let o = e._zod.def;
    if (o.values.length === 0) {
      n.not = {};
      return;
    }
    let i = [];
    for (let s of o.values)
      if (s === void 0) {
        if (he(e, t, n, r, 'Literal `undefined` cannot be represented in JSON Schema')) return;
      } else if (typeof s == 'bigint') {
        if (he(e, t, n, r, 'BigInt literals cannot be represented in JSON Schema')) return;
        i.push(Number(s));
      } else i.push(s);
    if (i.length !== 0)
      if (i.length === 1) {
        let s = i[0];
        ((n.type = s === null ? 'null' : typeof s),
          t.target === 'draft-04' || t.target === 'openapi-3.0' ? (n.enum = [s]) : (n.const = s));
      } else
        (i.every((s) => typeof s == 'number') && (n.type = 'number'),
          i.every((s) => typeof s == 'string') && (n.type = 'string'),
          i.every((s) => typeof s == 'boolean') && (n.type = 'boolean'),
          i.every((s) => s === null) && (n.type = 'null'),
          (n.enum = i));
  };
var ga = (e, t, n, r) => {
  he(e, t, n, r, 'Custom types cannot be represented in JSON Schema');
};
var _a = (e, t, n, r) => {
  he(e, t, n, r, 'Transforms cannot be represented in JSON Schema');
};
var ba = (e, t, n, r) => {
  let o = n,
    i = e._zod.def,
    { minimum: s, maximum: u } = te(e);
  (typeof s == 'number' && (o.minItems = s),
    typeof u == 'number' && (o.maxItems = u),
    (o.type = 'array'),
    (o.items = U(i.element, t, { ...r, path: [...r.path, 'items'] })));
};
function Kt(e) {
  let t = e._zod.def;
  return t.type === 'pipe' && t.in._zod.traits.has('$ZodTransform')
    ? Kt(t.out)
    : t.type === 'catch'
      ? Kt(t.innerType)
      : e._zod.optin;
}
var xa = (e, t, n, r) => {
    let o = n,
      i = e._zod.def,
      s = i.shape;
    if (
      Object.getOwnPropertySymbols(s).length &&
      he(e, t, o, r, 'Symbol keys cannot be represented in JSON Schema')
    )
      return;
    ((o.type = 'object'), (o.properties = {}));
    for (let p in s) Q(o.properties, p, U(s[p], t, { ...r, path: [...r.path, 'properties', p] }));
    let d = [];
    for (let p of Object.keys(s)) {
      let f = i.shape[p];
      (t.io === 'input' ? Kt(f) === void 0 : f._zod.optout === void 0) && d.push(p);
    }
    (d.length > 0 && (o.required = d),
      i.catchall?._zod.def.type === 'never'
        ? (o.additionalProperties = !1)
        : i.catchall
          ? i.catchall &&
            (o.additionalProperties = U(i.catchall, t, {
              ...r,
              path: [...r.path, 'additionalProperties'],
            }))
          : t.io === 'output' && (o.additionalProperties = !1));
  },
  ya = (e, t, n, r) => {
    let o = e._zod.def,
      i = o.inclusive === !1,
      s = o.options.map((u, d) => U(u, t, { ...r, path: [...r.path, i ? 'oneOf' : 'anyOf', d] }));
    i ? (n.oneOf = s) : (n.anyOf = s);
  },
  wa = (e, t, n, r) => {
    let o = e._zod.def,
      i = U(o.left, t, { ...r, path: [...r.path, 'allOf', 0] }),
      s = U(o.right, t, { ...r, path: [...r.path, 'allOf', 1] }),
      u = (p) => 'allOf' in p && Object.keys(p).length === 1,
      d = [...(u(i) ? i.allOf : [i]), ...(u(s) ? s.allOf : [s])];
    ((n.allOf = d), t.intersections.push(d));
  };
function _r(e, t, n) {
  if (t.$ref) {
    if (n.has(t)) return t;
    n.add(t);
    let y = e.get(t)?.def;
    if (!y) return t;
    let v = _r(e, y, n);
    return v === y ? t : v;
  }
  for (let y of ['anyOf', 'oneOf']) {
    let v = t[y];
    if (!Array.isArray(v)) continue;
    let w = v.map((E) => _r(e, E, n));
    w.some((E, F) => E !== v[F]) && (t = { ...t, [y]: w });
  }
  let r = Array.isArray(t.type) ? t.type : [t.type],
    o = !r.includes('string') && r.some((y) => y === 'number' || y === 'integer'),
    i = t.enum ?? (t.const !== void 0 ? [t.const] : void 0);
  if (!o && !i?.some((y) => typeof y == 'number')) return t;
  let {
    minimum: s,
    maximum: u,
    exclusiveMinimum: d,
    exclusiveMaximum: p,
    multipleOf: f,
    format: _,
    id: x,
    ...b
  } = t;
  return (
    b.enum
      ? (b.enum = b.enum.map((y) => (typeof y == 'number' ? String(y) : y)))
      : typeof b.const == 'number' && (b.const = String(b.const)),
    o && ((b.type = 'string'), i || (b.pattern = (r.includes('number') ? tt : Un).source)),
    b
  );
}
var br = new WeakMap();
function yd(e) {
  let t = new Map();
  for (let r of e.seen.values()) r.def && !t.has(r.schema) && t.set(r.schema, r);
  let n = new Map();
  for (let r of br.get(e) ?? []) {
    let o = e.seen.get(r),
      i = (o?.def ?? o?.schema)?.propertyNames;
    if (!i || i === !0 || n.has(i)) continue;
    let s = _r(t, i, new Set());
    s !== i && n.set(i, s);
  }
  if (n.size)
    for (let r of e.seen.values())
      for (let o of [r.schema, r.def]) {
        let i = o && n.get(o.propertyNames);
        i && (o.propertyNames = i);
      }
}
var va = (e, t, n, r) => {
    let o = n,
      i = e._zod.def;
    o.type = 'object';
    let s = i.keyType,
      u = te(s).patterns;
    if (i.mode === 'loose' && u && u.size > 0) {
      let f = U(i.valueType, t, { ...r, path: [...r.path, 'patternProperties', '*'] });
      o.patternProperties = {};
      for (let _ of u) Q(o.patternProperties, aa(_).source, f);
    } else {
      if (t.target === 'draft-07' || t.target === 'draft-2020-12') {
        o.propertyNames = U(i.keyType, t, { ...r, path: [...r.path, 'propertyNames'] });
        let f = br.get(t);
        (f || ((f = []), br.set(t, f), t.deferred.push(() => yd(t))), f.push(e));
      }
      o.additionalProperties = U(i.valueType, t, {
        ...r,
        path: [...r.path, 'additionalProperties'],
      });
    }
    let d = s._zod.values,
      p = t.io === 'input' && Kt(i.valueType) !== void 0;
    if (d && !i.partial && !p) {
      let f = [...d].filter((_) => typeof _ == 'string' || typeof _ == 'number');
      f.length > 0 && (o.required = f.map(String));
    }
  },
  ka = (e, t, n, r) => {
    let o = e._zod.def,
      i = U(o.innerType, t, r),
      s = t.seen.get(e);
    t.target === 'openapi-3.0'
      ? ((s.ref = o.innerType), (n.nullable = !0))
      : (n.anyOf = [i, { type: 'null' }]);
  },
  Sa = (e, t, n, r) => {
    let o = e._zod.def;
    U(o.innerType, t, r);
    let i = t.seen.get(e);
    i.ref = o.innerType;
  },
  xr = Symbol();
function $a(e, t, n, r, o) {
  let i = !1,
    s = JSON.stringify(e, (u, d) => (typeof d != 'bigint' ? d : ((i = !0), null)));
  return i
    ? (he(t, n, r, o, 'BigInt defaults cannot be represented in JSON Schema'), xr)
    : JSON.parse(s);
}
var Ea = (e, t, n, r) => {
    let o = e._zod.def;
    U(o.innerType, t, r);
    let i = t.seen.get(e);
    i.ref = o.innerType;
    let s = $a(o.defaultValue, e, t, n, r);
    s !== xr && (n.default = s);
  },
  Pa = (e, t, n, r) => {
    let o = e._zod.def;
    U(o.innerType, t, r);
    let i = t.seen.get(e);
    if (((i.ref = o.innerType), t.io !== 'input')) return;
    let s = $a(o.defaultValue, e, t, n, r);
    s !== xr && (n._prefault = s);
  },
  Oa = (e, t, n, r) => {
    let o = e._zod.def;
    U(o.innerType, t, r);
    let i = t.seen.get(e);
    i.ref = o.innerType;
    let s;
    try {
      s = o.catchValue(void 0);
    } catch {
      he(e, t, n, r, 'Dynamic catch values are not supported in JSON Schema');
      return;
    }
    n.default = s;
  },
  Ia = (e, t, n, r) => {
    let o = e._zod.def,
      i = o.in._zod.traits.has('$ZodTransform'),
      s = t.io === 'input' ? (i ? o.out : o.in) : o.out;
    U(s, t, r);
    let u = t.seen.get(e);
    u.ref = s;
  },
  Za = (e, t, n, r) => {
    let o = e._zod.def;
    U(o.innerType, t, r);
    let i = t.seen.get(e);
    ((i.ref = o.innerType), (n.readOnly = !0));
  };
var yr = (e, t, n, r) => {
  let o = e._zod.def;
  U(o.innerType, t, r);
  let i = t.seen.get(e);
  i.ref = o.innerType;
};
var Ra = new WeakSet([Object.prototype, Error.prototype]);
function Gt(e, t, n) {
  Object.defineProperty(e, t, {
    configurable: !0,
    enumerable: !1,
    get() {
      let r = n(this);
      return (Object.defineProperty(this, t, { value: r, configurable: !0, writable: !0 }), r);
    },
    set(r) {
      Object.defineProperty(this, t, { value: r, configurable: !0, writable: !0 });
    },
  });
}
var Id = (e, t) => {
  (ei.init(e, t), (e.name = 'ZodError'));
  let n = Object.getPrototypeOf(e);
  Ra.has(n) ||
    (Ra.add(n),
    Gt(n, 'format', (r) => (o) => An(r, o)),
    Gt(n, 'flatten', (r) => (o) => jn(r, o)),
    Gt(n, 'addIssue', (r) => (o) => {
      (r.issues.push(o), (r.message = JSON.stringify(r.issues, Ae, 2)));
    }),
    Gt(n, 'addIssues', (r) => (o) => {
      (r.issues.push(...o), (r.message = JSON.stringify(r.issues, Ae, 2)));
    }),
    Object.defineProperty(n, 'isEmpty', {
      configurable: !0,
      enumerable: !1,
      get() {
        return this.issues.length === 0;
      },
    }));
};
var Y = z('ZodError', Id, void 0, { Parent: Error });
var Ca = Et(Y),
  Ta = Pt(Y),
  ja = Ot(Y),
  Aa = It(Y),
  Na = ni(Y),
  Ma = ri(Y),
  Da = oi(Y),
  La = ii(Y),
  Ua = si(Y),
  qa = ci(Y),
  Fa = ai(Y),
  Ha = ui(Y);
function Rd() {
  G.localeError || W(uc());
}
function Xt() {
  G.memoizer || W({ memoizer: er() });
}
var N = z('ZodType', (e, t) => (Rd(), C.init(e, t), (e.def = t), (e.type = t.type), e), {
    check(...e) {
      let t = this.def;
      return this.clone(
        $.mergeDefs(t, {
          checks: [
            ...(t.checks ?? []),
            ...e.map((n) =>
              typeof n == 'function'
                ? { _zod: { check: n, def: { check: 'custom' }, onattach: [] } }
                : n,
            ),
          ],
        }),
        { parent: !0 },
      );
    },
    with(...e) {
      return this.check(...e);
    },
    clone(e, t) {
      return ee(this, e, t);
    },
    brand() {
      return this;
    },
    register(e, t) {
      return (e.add(this, t), this);
    },
    refine(e, t) {
      return this.check(vp(e, t));
    },
    superRefine(e, t) {
      return this.check(kp(e, t));
    },
    overwrite(e) {
      return this.check(we(e));
    },
    optional() {
      return Ja(this);
    },
    exactOptional() {
      return lp(this);
    },
    nullable() {
      return Ka(this);
    },
    nullish() {
      return Ja(Ka(this));
    },
    nonoptional(e) {
      return zp(this, e);
    },
    array() {
      return Z(this);
    },
    or(e) {
      return S([this, e]);
    },
    and(e) {
      return ue(this, e);
    },
    transform(e) {
      return Va(this, eu(e));
    },
    default(e) {
      return fp(this, e);
    },
    prefault(e) {
      return mp(this, e);
    },
    catch(e) {
      return _p(this, e);
    },
    pipe(e) {
      return Va(this, e);
    },
    readonly() {
      return yp(this);
    },
    describe(e) {
      let t = this.clone();
      return (ye.add(t, { description: e }), t);
    },
    meta(...e) {
      if (e.length === 0) return ye.get(this);
      let t = this.clone();
      return (ye.add(t, e[0]), t);
    },
    isOptional() {
      return this.safeParse(void 0).success;
    },
    isNullable() {
      return this.safeParse(null).success;
    },
    apply(e, ...t) {
      return t.length === 0 ? e(this) : e(this, ...t);
    },
    get '~standard'() {
      return $.hide(this, '~standard', {
        ...Jn(this),
        jsonSchema: { input: at(this, 'input'), output: at(this, 'output') },
      });
    },
    set '~standard'(e) {
      $.own(this, '~standard', e);
    },
    parse: function e(t, n) {
      return Ca(this, t, n, { callee: e });
    },
    parseAsync: async function e(t, n) {
      return await Ta(this, t, n, { callee: e });
    },
    safeParse(e, t) {
      return ja(this, e, t);
    },
    async safeParseAsync(e, t) {
      return Aa(this, e, t);
    },
    get spa() {
      return this?.safeParseAsync;
    },
    set spa(e) {
      $.own(this, 'spa', e);
    },
    validate(e, t) {
      return Nn(this, e, t);
    },
    validateAsync(e, t) {
      return Mn(this, e, t);
    },
    encode: function e(t, n) {
      return Na(this, t, n, { callee: e });
    },
    decode: function e(t, n) {
      return Ma(this, t, n, { callee: e });
    },
    encodeAsync: async function e(t, n) {
      return await Da(this, t, n, { callee: e });
    },
    decodeAsync: async function e(t, n) {
      return await La(this, t, n, { callee: e });
    },
    safeEncode(e, t) {
      return Ua(this, e, t);
    },
    safeDecode(e, t) {
      return qa(this, e, t);
    },
    async safeEncodeAsync(e, t) {
      return Fa(this, e, t);
    },
    async safeDecodeAsync(e, t) {
      return Ha(this, e, t);
    },
    toJSONSchema(e) {
      return Qc(this, {})(e);
    },
    get description() {
      return ye.get(this)?.description;
    },
    get _def() {
      return this._zod.def;
    },
  }),
  Ga = z(
    '_ZodString',
    (e, t) => {
      (At.init(e, t), N.init(e, t), (e._zod.processJSONSchema = (n, r, o) => ua(e, n, r, o)));
    },
    $.derived(
      {
        format: (e) => te(e).format ?? null,
        minLength: (e) => te(e).minimum ?? null,
        maxLength: (e) => te(e).maximum ?? null,
      },
      {
        regex(...e) {
          return this.check(rr(...e));
        },
        includes(...e) {
          return this.check(sr(...e));
        },
        startsWith(...e) {
          return this.check(cr(...e));
        },
        endsWith(...e) {
          return this.check(ar(...e));
        },
        min(...e) {
          return this.check(Le(...e));
        },
        max(...e) {
          return this.check(Bt(...e));
        },
        length(...e) {
          return this.check(Jt(...e));
        },
        nonempty(...e) {
          return this.check(Le(1, ...e));
        },
        lowercase(e) {
          return this.check(or(e));
        },
        uppercase(e) {
          return this.check(ir(e));
        },
        trim() {
          return this.check(lr());
        },
        normalize(...e) {
          return this.check(ur(...e));
        },
        toLowerCase() {
          return this.check(dr());
        },
        toUpperCase() {
          return this.check(pr());
        },
        slugify() {
          return this.check(fr());
        },
      },
    ),
  ),
  Cd = z(
    'ZodString',
    (e, t) => {
      (At.init(e, t), Ga.init(e, t));
    },
    {
      email(e) {
        return this.check(hc(Md, e));
      },
      url(e) {
        return this.check(nr(Wa, e));
      },
      jwt(e) {
        return this.check(Tc(ep, e));
      },
      emoji(e) {
        return this.check(xc(Ld, e));
      },
      guid(e) {
        return this.check(mc(Dd, e));
      },
      uuid(e) {
        return this.check(zc(Wt, e));
      },
      uuidv4(e) {
        return this.check(gc(Wt, e));
      },
      uuidv6(e) {
        return this.check(_c(Wt, e));
      },
      uuidv7(e) {
        return this.check(bc(Wt, e));
      },
      nanoid(e) {
        return this.check(yc(Ud, e));
      },
      cuid(e) {
        return this.check(wc(qd, e));
      },
      cuid2(e) {
        return this.check(vc(Fd, e));
      },
      ulid(e) {
        return this.check(kc(Hd, e));
      },
      base64(e) {
        return this.check(Zc(Xd, e));
      },
      base64url(e) {
        return this.check(Rc(Yd, e));
      },
      xid(e) {
        return this.check(Sc(Bd, e));
      },
      ksuid(e) {
        return this.check($c(Jd, e));
      },
      ipv4(e) {
        return this.check(Ec(Kd, e));
      },
      ipv6(e) {
        return this.check(Pc(Vd, e));
      },
      cidrv4(e) {
        return this.check(Oc(Gd, e));
      },
      cidrv6(e) {
        return this.check(Ic(Wd, e));
      },
      e164(e) {
        return this.check(Cc(Qd, e));
      },
      datetime(e) {
        return this.check(jc(Td, e));
      },
      date(e) {
        return this.check(Ac(jd, e));
      },
      time(e) {
        return this.check(Nc(Ad, e));
      },
      duration(e) {
        return this.check(Mc(Nd, e));
      },
    },
  );
function c(e) {
  return fc(Cd, e);
}
var D = z('ZodStringFormat', (e, t) => {
    (T.init(e, t), Ga.init(e, t));
  }),
  Td = z('ZodISODateTime', (e, t) => {
    (ws.init(e, t), D.init(e, t));
  }),
  jd = z('ZodISODate', (e, t) => {
    (vs.init(e, t), D.init(e, t));
  }),
  Ad = z('ZodISOTime', (e, t) => {
    (ks.init(e, t), D.init(e, t));
  }),
  Nd = z('ZodISODuration', (e, t) => {
    (Ss.init(e, t), D.init(e, t));
  }),
  Md = z('ZodEmail', (e, t) => {
    (ds.init(e, t), D.init(e, t));
  });
var Dd = z('ZodGUID', (e, t) => {
  (us.init(e, t), D.init(e, t));
});
var Wt = z('ZodUUID', (e, t) => {
  (ls.init(e, t), D.init(e, t));
});
var Wa = z('ZodURL', (e, t) => {
  (hs.init(e, t), D.init(e, t));
});
function Xa(e) {
  return nr(Wa, e);
}
var Ld = z('ZodEmoji', (e, t) => {
  (ms.init(e, t), D.init(e, t));
});
var Ud = z('ZodNanoID', (e, t) => {
  (zs.init(e, t), D.init(e, t));
});
var qd = z('ZodCUID', (e, t) => {
  (gs.init(e, t), D.init(e, t));
});
var Fd = z('ZodCUID2', (e, t) => {
  (_s.init(e, t), D.init(e, t));
});
var Hd = z('ZodULID', (e, t) => {
  (bs.init(e, t), D.init(e, t));
});
var Bd = z('ZodXID', (e, t) => {
  (xs.init(e, t), D.init(e, t));
});
var Jd = z('ZodKSUID', (e, t) => {
  (ys.init(e, t), D.init(e, t));
});
var Kd = z('ZodIPv4', (e, t) => {
  ($s.init(e, t), D.init(e, t));
});
var Vd = z('ZodIPv6', (e, t) => {
  (Ps.init(e, t), D.init(e, t));
});
var Gd = z('ZodCIDRv4', (e, t) => {
  (Os.init(e, t), D.init(e, t));
});
var Wd = z('ZodCIDRv6', (e, t) => {
  (Is.init(e, t), D.init(e, t));
});
var Xd = z('ZodBase64', (e, t) => {
  (Rs.init(e, t), D.init(e, t));
});
var Yd = z('ZodBase64URL', (e, t) => {
  (Cs.init(e, t), D.init(e, t));
});
var Qd = z('ZodE164', (e, t) => {
  (Ts.init(e, t), D.init(e, t));
});
var ep = z('ZodJWT', (e, t) => {
  (js.init(e, t), D.init(e, t));
});
var Ya = z(
  'ZodNumber',
  (e, t) => {
    (Vn.init(e, t),
      N.init(e, t),
      (e._zod.processJSONSchema = (n, r, o) => la(e, n, r, o)),
      (e.isFinite = !0));
  },
  $.derived(
    {
      minValue: (e) => {
        let { minimum: t, exclusiveMinimum: n } = te(e);
        return Math.max(t ?? Number.NEGATIVE_INFINITY, n ?? Number.NEGATIVE_INFINITY);
      },
      maxValue: (e) => {
        let { maximum: t, exclusiveMaximum: n } = te(e);
        return Math.min(t ?? Number.POSITIVE_INFINITY, n ?? Number.POSITIVE_INFINITY);
      },
      isInt: (e) => {
        let { isInt: t, multipleOf: n } = te(e);
        return !!t || !!n?.some(Number.isSafeInteger);
      },
      format: (e) => te(e).format ?? null,
    },
    {
      gt(e, t) {
        return this.check(Ft(e, t));
      },
      gte(e, t) {
        return this.check(st(e, t));
      },
      min(e, t) {
        return this.check(st(e, t));
      },
      lt(e, t) {
        return this.check(qt(e, t));
      },
      lte(e, t) {
        return this.check(it(e, t));
      },
      max(e, t) {
        return this.check(it(e, t));
      },
      int(e) {
        return this.check(ne(e));
      },
      safe(e) {
        return this.check(ne(e));
      },
      positive(e) {
        return this.check(Ft(0, e));
      },
      nonnegative(e) {
        return this.check(st(0, e));
      },
      negative(e) {
        return this.check(qt(0, e));
      },
      nonpositive(e) {
        return this.check(it(0, e));
      },
      multipleOf(e, t) {
        return this.check(Ht(e, t));
      },
      step(e, t) {
        return this.check(Ht(e, t));
      },
      finite() {
        return this;
      },
    },
  ),
);
function me(e) {
  return Dc(Ya, e);
}
var tp = z('ZodNumberFormat', (e, t) => {
  (As.init(e, t), Ya.init(e, t));
});
function ne(e) {
  return Lc(tp, e);
}
var np = z('ZodBoolean', (e, t) => {
  (Ns.init(e, t), N.init(e, t), (e._zod.processJSONSchema = (n, r, o) => da(e, n, r, o)));
});
function J(e) {
  return Uc(np, e);
}
var rp = z('ZodNull', (e, t) => {
  (Ms.init(e, t), N.init(e, t), (e._zod.processJSONSchema = (n, r, o) => pa(e, n, r, o)));
});
function Qa(e) {
  return qc(rp, e);
}
var op = z('ZodUnknown', (e, t) => {
  (Ds.init(e, t), N.init(e, t), (e._zod.processJSONSchema = (n, r, o) => ha(e, n, r, o)));
});
function h() {
  return Fc(op);
}
var ip = z('ZodNever', (e, t) => {
  (Ls.init(e, t), N.init(e, t), (e._zod.processJSONSchema = (n, r, o) => fa(e, n, r, o)));
});
function sp(e) {
  return Hc(ip, e);
}
var cp = z(
  'ZodArray',
  (e, t) => {
    (Xt(),
      Us.init(e, t),
      N.init(e, t),
      (e._zod.processJSONSchema = (n, r, o) => ba(e, n, r, o)),
      (e.element = t.element));
  },
  {
    min(e, t) {
      return this.check(Le(e, t));
    },
    nonempty(e) {
      return this.check(Le(1, e));
    },
    max(e, t) {
      return this.check(Bt(e, t));
    },
    length(e, t) {
      return this.check(Jt(e, t));
    },
    unwrap() {
      return this.element;
    },
  },
);
function Z(e, t) {
  return Bc(cp, e, t);
}
var vr = z(
  'ZodObject',
  (e, t) => {
    (Xt(),
      Hs.init(e, t),
      N.init(e, t),
      (e._zod.processJSONSchema = (n, r, o) => xa(e, n, r, o)),
      $.installLazyProp(e, 'shape', (n) => n._zod.def.shape, !1));
  },
  {
    keyof() {
      return ap(Object.keys(this._zod.def.shape));
    },
    catchall(e) {
      return this.clone($.mergeDefs(this._zod.def, { catchall: e }));
    },
    passthrough() {
      return this.clone($.mergeDefs(this._zod.def, { catchall: h() }));
    },
    loose() {
      return this.clone($.mergeDefs(this._zod.def, { catchall: h() }));
    },
    strict() {
      return this.clone($.mergeDefs(this._zod.def, { catchall: sp() }));
    },
    strip() {
      return this.clone($.mergeDefs(this._zod.def, { catchall: void 0 }));
    },
    extend(e) {
      return $.extend(this, e);
    },
    safeExtend(e) {
      return $.safeExtend(this, e);
    },
    merge(e) {
      return $.merge(this, e);
    },
    pick(e) {
      return $.pick(this, e);
    },
    omit(e) {
      return $.omit(this, e);
    },
    partial(...e) {
      return $.partial(tu, this, e[0]);
    },
    exactPartial(...e) {
      return $.partial(nu, this, e[0], 'exactPartial');
    },
    required(...e) {
      return $.required(ru, this, e[0]);
    },
  },
);
function l(e, t) {
  let n = { type: 'object', shape: e ?? {}, ...$.normalizeParams(t) };
  return new vr(n);
}
var kr = z('ZodUnion', (e, t) => {
  (Bs.init(e, t),
    N.init(e, t),
    (e._zod.processJSONSchema = (n, r, o) => ya(e, n, r, o)),
    (e.options = t.options));
});
function S(e, t) {
  return new kr({ type: 'union', options: e, ...$.normalizeParams(t) });
}
var Sr = z('ZodIntersection', (e, t) => {
  (Js.init(e, t), N.init(e, t), (e._zod.processJSONSchema = (n, r, o) => wa(e, n, r, o)));
});
function ue(e, t) {
  return new Sr({ type: 'intersection', left: e, right: t });
}
var Ba = z('ZodRecord', (e, t) => {
  (Xt(),
    Ks.init(e, t),
    N.init(e, t),
    (e._zod.processJSONSchema = (n, r, o) => va(e, n, r, o)),
    (e.keyType = t.keyType),
    (e.valueType = t.valueType));
});
function m(e, t, n) {
  return !t || !t._zod
    ? new Ba({ type: 'record', keyType: c(), valueType: e, ...$.normalizeParams(t) })
    : new Ba({ type: 'record', keyType: e, valueType: t, ...$.normalizeParams(n) });
}
var wr = z('ZodEnum', (e, t) => {
  (Vs.init(e, t),
    N.init(e, t),
    (e._zod.processJSONSchema = (r, o, i) => ma(e, r, o, i)),
    (e.enum = t.entries),
    (e.options = [...e._zod.values]));
  let n = new Set(Object.keys(t.entries));
  ((e.extract = (r, o) => {
    let i = {};
    for (let s of r)
      if (n.has(s)) i[s] = t.entries[s];
      else throw new Error(`Key ${s} not found in enum`);
    return new wr({ ...t, checks: [], ...$.normalizeParams(o), entries: i });
  }),
    (e.exclude = (r, o) => {
      let i = { ...t.entries };
      for (let s of r)
        if (n.has(s)) delete i[s];
        else throw new Error(`Key ${s} not found in enum`);
      return new wr({ ...t, checks: [], ...$.normalizeParams(o), entries: i });
    }));
});
function ap(e, t) {
  let n = Array.isArray(e) ? Object.fromEntries(e.map((r) => [r, r])) : e;
  return new wr({ type: 'enum', entries: n, ...$.normalizeParams(t) });
}
var $r = z('ZodLiteral', (e, t) => {
  (Gs.init(e, t),
    N.init(e, t),
    (e._zod.processJSONSchema = (n, r, o) => za(e, n, r, o)),
    (e.values = new Set(t.values)),
    Object.defineProperty(e, 'value', {
      get() {
        if (t.values.length > 1)
          throw new Error(
            'This schema contains multiple valid literal values. Use `.values` instead.',
          );
        return t.values[0];
      },
    }));
});
function g(e, t) {
  return new $r({ type: 'literal', values: Array.isArray(e) ? e : [e], ...$.normalizeParams(t) });
}
var up = z('ZodTransform', (e, t) => {
  (Xt(),
    Ws.init(e, t),
    N.init(e, t),
    (e._zod.processJSONSchema = (n, r, o) => _a(e, n, r, o)),
    (e._zod.parse = (n, r) => {
      if (r.direction === 'backward') throw new Me(e.constructor.name);
      n.addIssue = (i) => {
        if (typeof i == 'string') n.issues.push($.issue(i, n.value, t));
        else {
          let s = i;
          (s.fatal && (s.continue = !1),
            s.code ?? (s.code = 'custom'),
            'input' in s || (s.input = n.value),
            s.inst ?? (s.inst = e),
            n.issues.push($.issue(s)));
        }
      };
      let o = t.transform(n.value, n);
      return o instanceof Promise ? o.then((i) => ((n.value = i), n)) : ((n.value = o), n);
    }));
});
function eu(e) {
  return new up({ type: 'transform', transform: e });
}
var tu = z('ZodOptional', (e, t) => {
  (Gn.init(e, t),
    N.init(e, t),
    (e._zod.processJSONSchema = (n, r, o) => yr(e, n, r, o)),
    (e.unwrap = () => e._zod.def.innerType));
});
function Ja(e) {
  return new tu({ type: 'optional', innerType: e });
}
var nu = z('ZodExactOptional', (e, t) => {
  (Xs.init(e, t),
    N.init(e, t),
    (e._zod.processJSONSchema = (n, r, o) => yr(e, n, r, o)),
    (e.unwrap = () => e._zod.def.innerType));
});
function lp(e) {
  return new nu({ type: 'optional', innerType: e });
}
var dp = z('ZodNullable', (e, t) => {
  (Ys.init(e, t),
    N.init(e, t),
    (e._zod.processJSONSchema = (n, r, o) => ka(e, n, r, o)),
    (e.unwrap = () => e._zod.def.innerType));
});
function Ka(e) {
  return new dp({ type: 'nullable', innerType: e });
}
var pp = z('ZodDefault', (e, t) => {
  (Qs.init(e, t),
    N.init(e, t),
    (e._zod.processJSONSchema = (n, r, o) => Ea(e, n, r, o)),
    (e.unwrap = () => e._zod.def.innerType),
    (e.removeDefault = e.unwrap));
});
function fp(e, t) {
  return new pp({
    type: 'default',
    innerType: e,
    get defaultValue() {
      return typeof t == 'function' ? t() : $.shallowClone(t);
    },
  });
}
var hp = z('ZodPrefault', (e, t) => {
  (ec.init(e, t),
    N.init(e, t),
    (e._zod.processJSONSchema = (n, r, o) => Pa(e, n, r, o)),
    (e.unwrap = () => e._zod.def.innerType));
});
function mp(e, t) {
  return new hp({
    type: 'prefault',
    innerType: e,
    get defaultValue() {
      return typeof t == 'function' ? t() : $.shallowClone(t);
    },
  });
}
var ru = z('ZodNonOptional', (e, t) => {
  (tc.init(e, t),
    N.init(e, t),
    (e._zod.processJSONSchema = (n, r, o) => Sa(e, n, r, o)),
    (e.unwrap = () => e._zod.def.innerType));
});
function zp(e, t) {
  return new ru({ type: 'nonoptional', innerType: e, ...$.normalizeParams(t) });
}
var gp = z('ZodCatch', (e, t) => {
  (nc.init(e, t),
    N.init(e, t),
    (e._zod.processJSONSchema = (n, r, o) => Oa(e, n, r, o)),
    (e.unwrap = () => e._zod.def.innerType),
    (e.removeCatch = e.unwrap));
});
function _p(e, t) {
  return new gp({
    type: 'catch',
    innerType: e,
    catchValue: typeof t == 'function' ? t : $.constantCatch(t),
  });
}
var ou = z('ZodPipe', (e, t) => {
  (Wn.init(e, t),
    N.init(e, t),
    (e._zod.processJSONSchema = (n, r, o) => Ia(e, n, r, o)),
    (e.in = t.in),
    (e.out = t.out));
});
function Va(e, t) {
  return new ou({ type: 'pipe', in: e, out: t });
}
var bp = z('ZodPreprocess', (e, t) => {
    (ou.init(e, t), rc.init(e, t));
  }),
  xp = z('ZodReadonly', (e, t) => {
    (oc.init(e, t),
      N.init(e, t),
      (e._zod.processJSONSchema = (n, r, o) => Za(e, n, r, o)),
      (e.unwrap = () => e._zod.def.innerType));
  });
function yp(e) {
  return new xp({ type: 'readonly', innerType: e });
}
var wp = z('ZodCustom', (e, t) => {
  (ic.init(e, t), N.init(e, t), (e._zod.processJSONSchema = (n, r, o) => ga(e, n, r, o)));
});
function vp(e, t = {}) {
  return Jc(wp, e, t);
}
function kp(e, t) {
  return Kc(e, t);
}
function Er(e, t) {
  return new bp({ type: 'pipe', in: eu(e), out: t });
}
var iu = Symbol('skippedItem');
function su(e, t, n) {
  let r = e['~standard'].validate(t);
  if (r instanceof Promise) return (r.catch(() => {}), e.parse(t));
  if (!r.issues) return r.value;
  for (let o of r.issues) n.addIssue({ ...o, input: t });
  return Ee;
}
function a(e, t) {
  return e.catch(t);
}
function ze(e, t) {
  let n = e.catch(t);
  return h().transform((r, o) =>
    r !== void 0
      ? n.parse(r)
      : (o.addIssue({ code: 'custom', message: 'Required value is missing' }), Ee),
  );
}
function cu(e, t) {
  if (e === null || typeof e != 'object' || Array.isArray(e)) return;
  let n = e[t];
  return typeof n == 'string' ? n : void 0;
}
function Pe(e, t, n) {
  return e.superRefine((r, o) => {
    let i = cu(r, t);
    i !== void 0 &&
      n.includes(i) &&
      o.addIssue({
        code: 'custom',
        path: [t],
        message: `${t} ${JSON.stringify(i)} is reserved by a known variant, but the value does not match that variant's schema`,
      });
  });
}
function Pr(e, t) {
  if (e instanceof Sr) return Pr(e.def.left, t) ?? Pr(e.def.right, t);
  if (e instanceof vr) {
    let n = e.shape[t];
    if (n instanceof $r) return n.value;
  }
}
function $p(e, t) {
  if (!(e instanceof kr)) return () => e;
  let { options: n } = e,
    r = n.map((u) => Pr(u, t)),
    o = (u) => S(n.filter((d, p) => r[p] === void 0 || r[p] === u)),
    i = new Map();
  for (let u of r) u !== void 0 && i.set(u, o(u));
  let s = o(void 0);
  return (u) => (u === void 0 ? e : (i.get(u) ?? s));
}
function Oe(e, t, n) {
  let r = $p(e, t);
  return h().transform((o, i) => {
    let s = cu(o, t),
      u = su(r(s), o, i);
    if (u === Ee) return Ee;
    let d = u;
    if (s !== void 0 && !n.includes(s)) {
      let p = o;
      for (let [f, _] of Object.entries(p))
        f !== '__proto__' && (Object.hasOwn(d, f) || (d[f] = _));
    }
    return d;
  });
}
function au(e, t) {
  return Er((n) => {
    if (n === null || typeof n != 'object' || Array.isArray(n)) return n;
    let r = n,
      o = r[t];
    if (o == null || typeof o == 'string') return n;
    let i = { ...r };
    return (delete i[t], i);
  }, e);
}
function M(e) {
  return Z(e.catch(iu)).transform((t) => t.filter((n) => n !== iu));
}
function V(e, t) {
  return Er((n) => (n === null ? t() : n), e);
}
function re() {
  return me().refine(Number.isInteger, { error: 'Invalid input: expected int, received number' });
}
function Or(e, t, n) {
  return h().transform((r, o) => {
    if (r !== null && typeof r == 'object' && !Array.isArray(r)) {
      let i = r[t];
      if (
        'reserved' in n
          ? typeof i == 'string' && n.reserved.includes(i)
          : i !== void 0 && !(typeof i == 'string' && n.allowed.includes(i))
      )
        return (
          o.addIssue({
            code: 'custom',
            path: [t],
            message:
              'reserved' in n
                ? `${t} ${JSON.stringify(i)} is reserved by another variant, but the value does not match that variant's schema`
                : `${t} ${JSON.stringify(i)} does not select this variant: omit it or use one of ${JSON.stringify(n.allowed)}`,
          }),
          Ee
        );
    }
    return su(e, r, o);
  });
}
var ve = S([re(), c()]).nullable(),
  j = c(),
  Zr = l({ sessionId: j, path: c(), content: c(), _meta: a(m(c(), h()).nullish(), () => {}) }),
  Rr = l({
    sessionId: j,
    path: c(),
    line: ne()
      .gte(0)
      .max(4294967295, { error: 'Invalid value: Expected uint32 to be <= 4294967295' })
      .nullish(),
    limit: ne()
      .gte(0)
      .max(4294967295, { error: 'Invalid value: Expected uint32 to be <= 4294967295' })
      .nullish(),
    _meta: a(m(c(), h()).nullish(), () => {}),
  }),
  Cr = c(),
  uu = S([
    g('read'),
    g('edit'),
    g('delete'),
    g('move'),
    g('search'),
    g('execute'),
    g('think'),
    g('fetch'),
    g('switch_mode'),
    g('other'),
  ]),
  lu = S([g('pending'), g('in_progress'), g('completed'), g('failed')]),
  Ep = S([g('assistant'), g('user')]),
  lt = l({
    audience: a(M(Ep).nullish(), () => {}),
    lastModified: a(c().nullish(), () => {}),
    priority: a(me().nullish(), () => {}),
    _meta: a(m(c(), h()).nullish(), () => {}),
  }),
  Pp = l({
    annotations: a(lt.nullish(), () => {}),
    text: c(),
    _meta: a(m(c(), h()).nullish(), () => {}),
  }),
  Op = l({
    annotations: a(lt.nullish(), () => {}),
    data: c(),
    mimeType: c(),
    uri: a(c().nullish(), () => {}),
    _meta: a(m(c(), h()).nullish(), () => {}),
  }),
  Ip = l({
    annotations: a(lt.nullish(), () => {}),
    data: c(),
    mimeType: c(),
    _meta: a(m(c(), h()).nullish(), () => {}),
  }),
  Zp = l({
    annotations: a(lt.nullish(), () => {}),
    description: a(c().nullish(), () => {}),
    mimeType: a(c().nullish(), () => {}),
    name: c(),
    size: a(re().nullish(), () => {}),
    title: a(c().nullish(), () => {}),
    uri: c(),
    _meta: a(m(c(), h()).nullish(), () => {}),
  }),
  Rp = l({
    mimeType: a(c().nullish(), () => {}),
    text: c(),
    uri: c(),
    _meta: a(m(c(), h()).nullish(), () => {}),
  }),
  Cp = l({
    blob: c(),
    mimeType: a(c().nullish(), () => {}),
    uri: c(),
    _meta: a(m(c(), h()).nullish(), () => {}),
  }),
  Tp = S([Rp, Cp]),
  jp = l({
    annotations: a(lt.nullish(), () => {}),
    resource: Tp,
    _meta: a(m(c(), h()).nullish(), () => {}),
  }),
  ke = S([
    Pp.and(l({ type: g('text') })),
    Op.and(l({ type: g('image') })),
    Ip.and(l({ type: g('audio') })),
    Zp.and(l({ type: g('resource_link') })),
    jp.and(l({ type: g('resource') })),
  ]),
  Ap = l({ content: ke, _meta: a(m(c(), h()).nullish(), () => {}) }),
  Np = l({
    path: c(),
    oldText: a(c().nullish(), () => {}),
    newText: c(),
    _meta: a(m(c(), h()).nullish(), () => {}),
  }),
  Fe = c(),
  Mp = l({ terminalId: Fe, _meta: a(m(c(), h()).nullish(), () => {}) }),
  Dp = l({ sessionId: j, _meta: a(m(c(), h()).nullish(), () => {}) }),
  du = S([
    Ap.and(l({ type: g('content') })),
    Np.and(l({ type: g('diff') })),
    Mp.and(l({ type: g('terminal') })),
    Dp.and(l({ type: g('session') })),
  ]),
  pu = l({
    path: c(),
    line: a(
      ne()
        .gte(0)
        .max(4294967295, { error: 'Invalid value: Expected uint32 to be <= 4294967295' })
        .nullish(),
      () => {},
    ),
    _meta: a(m(c(), h()).nullish(), () => {}),
  }),
  fu = l({
    toolCallId: Cr,
    kind: a(uu.nullish(), () => {}),
    status: a(lu.nullish(), () => {}),
    title: a(c().nullish(), () => {}),
    name: a(c().nullish(), () => {}),
    content: a(M(du).nullish(), () => {}),
    locations: a(M(pu).nullish(), () => {}),
    rawInput: a(h().optional(), () => {}),
    rawOutput: a(h().optional(), () => {}),
    _meta: a(m(c(), h()).nullish(), () => {}),
  }),
  hu = c(),
  Lp = S([g('allow_once'), g('allow_always'), g('reject_once'), g('reject_always')]),
  Up = l({ optionId: hu, name: c(), kind: Lp, _meta: a(m(c(), h()).nullish(), () => {}) }),
  Tr = l({ sessionId: j, toolCall: fu, options: Z(Up), _meta: a(m(c(), h()).nullish(), () => {}) }),
  mu = l({ name: c(), value: c(), _meta: a(m(c(), h()).nullish(), () => {}) }),
  jr = l({
    sessionId: j,
    command: c(),
    args: V(Z(c()), () => []).optional(),
    env: V(Z(mu), () => []).optional(),
    cwd: c().nullish(),
    outputByteLimit: re().gte(0).nullish(),
    _meta: a(m(c(), h()).nullish(), () => {}),
  }),
  Ar = l({ sessionId: j, terminalId: Fe, _meta: a(m(c(), h()).nullish(), () => {}) }),
  Nr = l({ sessionId: j, terminalId: Fe, _meta: a(m(c(), h()).nullish(), () => {}) }),
  Mr = l({ sessionId: j, terminalId: Fe, _meta: a(m(c(), h()).nullish(), () => {}) }),
  Dr = l({ sessionId: j, terminalId: Fe, _meta: a(m(c(), h()).nullish(), () => {}) }),
  Lr = l({ sessionId: j, toolCallId: a(Cr.nullish(), () => {}) }),
  Ur = l({ requestId: ve }),
  qp = g('object'),
  Fp = S([g('email'), g('uri'), g('date'), g('date-time')]),
  zu = l({
    const: c(),
    title: c(),
    description: a(c().nullish(), () => {}),
    _meta: a(m(c(), h()).nullish(), () => {}),
  }),
  Hp = l({
    title: a(c().nullish(), () => {}),
    description: a(c().nullish(), () => {}),
    minLength: ne()
      .gte(0)
      .max(4294967295, { error: 'Invalid value: Expected uint32 to be <= 4294967295' })
      .nullish(),
    maxLength: ne()
      .gte(0)
      .max(4294967295, { error: 'Invalid value: Expected uint32 to be <= 4294967295' })
      .nullish(),
    pattern: c().nullish(),
    format: Fp.nullish(),
    default: a(c().nullish(), () => {}),
    enum: Z(c()).nullish(),
    oneOf: Z(zu).nullish(),
    _meta: a(m(c(), h()).nullish(), () => {}),
  }),
  Bp = l({
    title: a(c().nullish(), () => {}),
    description: a(c().nullish(), () => {}),
    minimum: me().nullish(),
    maximum: me().nullish(),
    default: a(me().nullish(), () => {}),
    _meta: a(m(c(), h()).nullish(), () => {}),
  }),
  Jp = l({
    title: a(c().nullish(), () => {}),
    description: a(c().nullish(), () => {}),
    minimum: re().nullish(),
    maximum: re().nullish(),
    default: a(re().nullish(), () => {}),
    _meta: a(m(c(), h()).nullish(), () => {}),
  }),
  Kp = l({
    title: a(c().nullish(), () => {}),
    description: a(c().nullish(), () => {}),
    default: a(J().nullish(), () => {}),
    _meta: a(m(c(), h()).nullish(), () => {}),
  }),
  Vp = l({ enum: Z(c()), _meta: a(m(c(), h()).nullish(), () => {}) }),
  Gp = l({ anyOf: Z(zu), _meta: a(m(c(), h()).nullish(), () => {}) }),
  Wp = Oe(
    S([Vp.and(l({ type: g('string') })), Pe(l({ type: c() }), 'type', ['string']), Gp]),
    'type',
    ['string'],
  ),
  Xp = l({
    title: a(c().nullish(), () => {}),
    description: a(c().nullish(), () => {}),
    minItems: re().gte(0).nullish(),
    maxItems: re().gte(0).nullish(),
    items: Wp,
    default: a(M(c()).nullish(), () => {}),
    _meta: a(m(c(), h()).nullish(), () => {}),
  }),
  Yp = Oe(
    S([
      Hp.and(l({ type: g('string') })),
      Bp.and(l({ type: g('number') })),
      Jp.and(l({ type: g('integer') })),
      Kp.and(l({ type: g('boolean') })),
      Xp.and(l({ type: g('array') })),
      Pe(l({ type: c() }), 'type', ['array', 'boolean', 'integer', 'number', 'string']),
    ]),
    'type',
    ['array', 'boolean', 'integer', 'number', 'string'],
  ),
  Qp = l({
    type: a(qp.optional().default('object'), () => 'object'),
    title: a(c().nullish(), () => {}),
    properties: m(c(), Yp).optional().default({}),
    required: Z(c()).nullish(),
    description: a(c().nullish(), () => {}),
    _meta: a(m(c(), h()).nullish(), () => {}),
  }),
  ef = ue(S([Lr, Ur]), l({ requestedSchema: Qp })),
  gu = c(),
  tf = ue(S([Lr, Ur]), l({ elicitationId: gu, url: Xa() })),
  qr = Oe(
    ue(
      S([
        ef.and(l({ mode: g('form') })),
        tf.and(l({ mode: g('url') })),
        Pe(ue(S([Lr, Ur]), l({ mode: c() })), 'mode', ['form', 'url']),
      ]),
      l({ message: c(), _meta: a(m(c(), h()).nullish(), () => {}) }),
    ),
    'mode',
    ['form', 'url'],
  ),
  _u = h(),
  p_ = l({ id: ve, method: c(), params: S([Zr, Rr, Tr, jr, Ar, Nr, Mr, Dr, qr, _u]).nullish() }),
  bu = ne().gte(0).lte(65535),
  nf = l({
    image: a(J().optional().default(!1), () => !1),
    audio: a(J().optional().default(!1), () => !1),
    embeddedContext: a(J().optional().default(!1), () => !1),
    _meta: a(m(c(), h()).nullish(), () => {}),
  }),
  rf = l({
    http: a(J().optional().default(!1), () => !1),
    sse: a(J().optional().default(!1), () => !1),
    _meta: a(m(c(), h()).nullish(), () => {}),
  }),
  of = l({ _meta: a(m(c(), h()).nullish(), () => {}) }),
  sf = l({ _meta: a(m(c(), h()).nullish(), () => {}) }),
  cf = l({ _meta: a(m(c(), h()).nullish(), () => {}) }),
  af = l({ _meta: a(m(c(), h()).nullish(), () => {}) }),
  uf = l({ override: a(af.nullish(), () => {}), _meta: a(m(c(), h()).nullish(), () => {}) }),
  lf = l({ mode: a(uf.nullish(), () => {}), _meta: a(m(c(), h()).nullish(), () => {}) }),
  df = l({ _meta: a(m(c(), h()).nullish(), () => {}) }),
  pf = l({ _meta: a(m(c(), h()).nullish(), () => {}) }),
  ff = l({ _meta: a(m(c(), h()).nullish(), () => {}) }),
  hf = l({
    list: a(of.nullish(), () => {}),
    delete: a(sf.nullish(), () => {}),
    additionalDirectories: a(cf.nullish(), () => {}),
    systemPrompt: a(lf.nullish(), () => {}),
    title: a(df.nullish(), () => {}),
    resume: a(pf.nullish(), () => {}),
    close: a(ff.nullish(), () => {}),
    _meta: a(m(c(), h()).nullish(), () => {}),
  }),
  mf = l({ _meta: a(m(c(), h()).nullish(), () => {}) }),
  zf = l({ _meta: a(m(c(), h()).nullish(), () => {}) }),
  gf = l({
    status: a(mf.nullish(), () => {}),
    logout: a(zf.nullish(), () => {}),
    _meta: a(m(c(), h()).nullish(), () => {}),
  }),
  _f = l({
    loadSession: a(J().optional().default(!1), () => !1),
    promptCapabilities: a(
      nf.optional().default({ image: !1, audio: !1, embeddedContext: !1 }),
      () => ({ image: !1, audio: !1, embeddedContext: !1 }),
    ),
    mcpCapabilities: a(rf.optional().default({ http: !1, sse: !1 }), () => ({ http: !1, sse: !1 })),
    sessionCapabilities: a(hf.optional().default({}), () => ({})),
    auth: a(gf.optional().default({}), () => ({})),
    _meta: a(m(c(), h()).nullish(), () => {}),
  }),
  Fr = c(),
  bf = l({
    id: Fr,
    name: c(),
    description: a(c().nullish(), () => {}),
    args: V(Z(c()), () => []).optional(),
    env: V(m(c(), c()), () => ({})).optional(),
    _meta: a(m(c(), h()).nullish(), () => {}),
  }),
  xf = l({
    id: Fr,
    name: c(),
    description: a(c().nullish(), () => {}),
    _meta: a(m(c(), h()).nullish(), () => {}),
  }),
  yf = S([bf.and(l({ type: g('terminal') })), xf]),
  xu = l({
    name: c(),
    title: a(c().nullish(), () => {}),
    version: c(),
    _meta: a(m(c(), h()).nullish(), () => {}),
  }),
  wf = l({
    protocolVersion: bu,
    agentCapabilities: a(
      _f
        .optional()
        .default({
          loadSession: !1,
          promptCapabilities: { image: !1, audio: !1, embeddedContext: !1 },
          mcpCapabilities: { http: !1, sse: !1 },
          sessionCapabilities: {},
          auth: {},
        }),
      () => ({
        loadSession: !1,
        promptCapabilities: { image: !1, audio: !1, embeddedContext: !1 },
        mcpCapabilities: { http: !1, sse: !1 },
        sessionCapabilities: {},
        auth: {},
      }),
    ),
    authMethods: a(M(yf).optional().default([]), () => []),
    agentInfo: a(xu.nullish(), () => {}),
    _meta: a(m(c(), h()).nullish(), () => {}),
  }),
  vf = l({ _meta: a(m(c(), h()).nullish(), () => {}) }),
  kf = l({ _meta: a(m(c(), h()).nullish(), () => {}) }),
  yu = S([g('authenticated'), g('unauthenticated'), g('not_required'), g('unknown'), c()]),
  wu = l({
    label: c(),
    description: a(c().nullish(), () => {}),
    active: a(J().nullish(), () => {}),
    name: a(c().nullish(), () => {}),
    email: a(c().nullish(), () => {}),
    organization: a(c().nullish(), () => {}),
    _meta: a(m(c(), h()).nullish(), () => {}),
  }),
  Hr = l({
    state: yu,
    accounts: a(M(wu).optional(), () => []),
    _meta: a(m(c(), h()).nullish(), () => {}),
  }),
  Yt = c(),
  Sf = l({
    id: Yt,
    name: c(),
    description: a(c().nullish(), () => {}),
    _meta: a(m(c(), h()).nullish(), () => {}),
  }),
  Br = l({
    currentModeId: Yt,
    availableModes: ze(M(Sf), () => []),
    _meta: a(m(c(), h()).nullish(), () => {}),
  }),
  vu = c(),
  $f = S([g('mode'), g('model'), g('model_config'), g('speed'), g('thought_level'), c()]),
  Jr = c(),
  ku = l({
    value: Jr,
    name: c(),
    description: a(c().nullish(), () => {}),
    _meta: a(m(c(), h()).nullish(), () => {}),
  }),
  Ef = c(),
  Pf = l({
    group: Ef,
    name: c(),
    options: ze(M(ku), () => []),
    _meta: a(m(c(), h()).nullish(), () => {}),
  }),
  Of = S([Z(ku), Z(Pf)]),
  If = l({ currentValue: Jr, options: Of }),
  Zf = l({ currentValue: J() }),
  dt = ue(
    S([If.and(l({ type: g('select') })), Zf.and(l({ type: g('boolean') }))]),
    l({
      id: vu,
      name: c(),
      description: a(c().nullish(), () => {}),
      category: a($f.nullish(), () => {}),
      _meta: a(m(c(), h()).nullish(), () => {}),
    }),
  ),
  Rf = l({
    sessionId: j,
    modes: a(Br.nullish(), () => {}),
    configOptions: a(M(dt).nullish(), () => {}),
    _meta: a(m(c(), h()).nullish(), () => {}),
  }),
  Cf = l({
    modes: a(Br.nullish(), () => {}),
    configOptions: a(M(dt).nullish(), () => {}),
    _meta: a(m(c(), h()).nullish(), () => {}),
  }),
  Tf = l({
    sessionId: j,
    cwd: c(),
    additionalDirectories: a(M(c()).optional(), () => []),
    title: a(c().nullish(), () => {}),
    updatedAt: a(c().nullish(), () => {}),
    _meta: a(m(c(), h()).nullish(), () => {}),
  }),
  jf = l({
    sessions: ze(M(Tf), () => []),
    nextCursor: a(c().nullish(), () => {}),
    _meta: a(m(c(), h()).nullish(), () => {}),
  }),
  Af = l({ _meta: a(m(c(), h()).nullish(), () => {}) }),
  Nf = l({ title: c(), _meta: a(m(c(), h()).nullish(), () => {}) }),
  Mf = l({
    modes: a(Br.nullish(), () => {}),
    configOptions: a(M(dt).nullish(), () => {}),
    _meta: a(m(c(), h()).nullish(), () => {}),
  }),
  Df = l({ _meta: a(m(c(), h()).nullish(), () => {}) }),
  Lf = l({ _meta: a(m(c(), h()).nullish(), () => {}) }),
  Uf = l({ configOptions: ze(M(dt), () => []), _meta: a(m(c(), h()).nullish(), () => {}) }),
  qf = S([g('end_turn'), g('max_tokens'), g('max_turn_requests'), g('refusal'), g('cancelled')]),
  Ff = l({ stopReason: qf, _meta: a(m(c(), h()).nullish(), () => {}) }),
  Su = h(),
  Hf = S([
    g(-32700),
    g(-32600),
    g(-32601),
    g(-32602),
    g(-32603),
    g(-32800),
    g(-32e3),
    g(-32002),
    ne()
      .min(-2147483648, { error: 'Invalid value: Expected int32 to be >= -2147483648' })
      .max(2147483647, { error: 'Invalid value: Expected int32 to be <= 2147483647' }),
  ]),
  Kr = l({ code: Hf, message: c(), data: a(h().optional(), () => {}) }),
  f_ = S([
    l({ id: ve, result: S([wf, vf, kf, Hr, Rf, Cf, jf, Af, Nf, Mf, Df, Lf, Uf, Ff, Su]) }),
    l({ id: ve, error: Kr }),
  ]),
  ut = c(),
  Ir = l({
    content: ke,
    messageId: a(ut.nullish(), () => {}),
    _meta: a(m(c(), h()).nullish(), () => {}),
  }),
  Bf = l({
    toolCallId: Cr,
    title: c(),
    name: a(c().nullish(), () => {}),
    kind: a(uu.optional(), () => {}),
    status: a(lu.optional(), () => {}),
    content: a(M(du).optional(), () => []),
    locations: a(M(pu).optional(), () => []),
    rawInput: a(h().optional(), () => {}),
    rawOutput: a(h().optional(), () => {}),
    _meta: a(m(c(), h()).nullish(), () => {}),
  }),
  Jf = S([g('high'), g('medium'), g('low')]),
  Kf = S([g('pending'), g('in_progress'), g('completed')]),
  $u = l({ content: c(), priority: Jf, status: Kf, _meta: a(m(c(), h()).nullish(), () => {}) }),
  Vf = l({ entries: ze(M($u), () => []), _meta: a(m(c(), h()).nullish(), () => {}) }),
  Vr = c(),
  Gf = l({ planId: Vr, entries: ze(M($u), () => []), _meta: a(m(c(), h()).nullish(), () => {}) }),
  Wf = l({
    planId: Vr,
    content: c(),
    path: a(c().nullish(), () => {}),
    _meta: a(m(c(), h()).nullish(), () => {}),
  }),
  Xf = S([Gf.and(l({ type: g('items') })), Wf.and(l({ type: g('markdown') }))]),
  Yf = l({ plan: Xf, _meta: a(m(c(), h()).nullish(), () => {}) }),
  Qf = l({ planId: Vr, _meta: a(m(c(), h()).nullish(), () => {}) }),
  eh = l({ hint: c(), _meta: a(m(c(), h()).nullish(), () => {}) }),
  th = eh,
  nh = l({
    name: c(),
    description: c(),
    input: a(th.nullish(), () => {}),
    _meta: a(m(c(), h()).nullish(), () => {}),
  }),
  rh = l({ availableCommands: ze(M(nh), () => []), _meta: a(m(c(), h()).nullish(), () => {}) }),
  oh = l({ currentModeId: Yt, _meta: a(m(c(), h()).nullish(), () => {}) }),
  ih = l({ configOptions: ze(M(dt), () => []), _meta: a(m(c(), h()).nullish(), () => {}) }),
  sh = l({
    title: a(c().nullish(), () => {}),
    updatedAt: a(c().nullish(), () => {}),
    _meta: a(m(c(), h()).nullish(), () => {}),
  }),
  ch = l({ amount: me(), currency: c(), _meta: a(m(c(), h()).nullish(), () => {}) }),
  ah = l({
    used: re().gte(0),
    size: re().gte(0),
    cost: a(ch.nullish(), () => {}),
    _meta: a(m(c(), h()).nullish(), () => {}),
  }),
  uh = S([g('info'), g('warning'), g('error'), c()]),
  lh = l({
    severity: uh,
    title: c().min(1),
    description: a(c().nullish(), () => {}),
    _meta: a(m(c(), h()).nullish(), () => {}),
  }),
  Eu = c(),
  dh = S([g('in_progress'), g('completed'), g('failed'), g('cancelled'), c()]),
  ph = l({
    compactionId: Eu,
    status: dh,
    summary: a(M(ke).nullish(), () => {}),
    error: a(c().nullish(), () => {}),
    _meta: a(m(c(), h()).nullish(), () => {}),
  }),
  fh = l({ compactionId: Eu, content: ke, _meta: a(m(c(), h()).nullish(), () => {}) }),
  hh = l({ _meta: a(m(c(), h()).nullish(), () => {}) }),
  mh = l({ cancel: a(hh.nullish(), () => {}), _meta: a(m(c(), h()).nullish(), () => {}) }),
  zh = l({ _meta: a(m(c(), h()).nullish(), () => {}) }),
  gh = l({ error: a(Kr.nullish(), () => {}) }),
  _h = au(
    Oe(
      ue(
        S([
          l({ stopReason: g('end_turn') }),
          l({ stopReason: g('max_tokens') }),
          l({ stopReason: g('max_turn_requests') }),
          l({ stopReason: g('refusal') }),
          l({ stopReason: g('cancelled') }),
          gh.and(l({ stopReason: g('error') })),
          Pe(l({ stopReason: c() }), 'stopReason', [
            'cancelled',
            'end_turn',
            'error',
            'max_tokens',
            'max_turn_requests',
            'refusal',
          ]),
          l({ stopReason: Qa().optional() }),
        ]),
        l({ _meta: a(m(c(), h()).nullish(), () => {}), stopReason: a(c().nullish(), () => {}) }),
      ),
      'stopReason',
      ['cancelled', 'end_turn', 'error', 'max_tokens', 'max_turn_requests', 'refusal'],
    ),
    'stopReason',
  ),
  bh = l({ _meta: a(m(c(), h()).nullish(), () => {}) }),
  xh = l({ _meta: a(m(c(), h()).nullish(), () => {}) }),
  yh = Oe(
    S([
      zh.and(l({ state: g('running') })),
      _h.and(l({ state: g('idle') })),
      bh.and(l({ state: g('requires_action') })),
      xh.and(l({ state: g('unknown') })),
      Pe(l({ state: c() }), 'state', ['idle', 'requires_action', 'running', 'unknown']),
    ]),
    'state',
    ['idle', 'requires_action', 'running', 'unknown'],
  ),
  wh = l({
    sessionId: j,
    title: a(c().nullish(), () => {}),
    description: a(c().nullish(), () => {}),
    capabilities: a(mh.nullish(), () => {}),
    state: a(yh.nullish(), () => {}),
    cwd: c().nullish(),
    additionalDirectories: Z(c()).nullish(),
    _meta: a(m(c(), h()).nullish(), () => {}),
  }),
  vh = l({
    messageId: ut,
    senderSessionId: a(j.nullish(), () => {}),
    recipientSessionId: a(j.nullish(), () => {}),
    senderMessageId: a(ut.nullish(), () => {}),
    recipientMessageId: a(ut.nullish(), () => {}),
    content: a(M(ke).nullish(), () => {}),
    _meta: a(m(c(), h()).nullish(), () => {}),
  }),
  kh = l({ messageId: ut, content: ke, _meta: a(m(c(), h()).nullish(), () => {}) }),
  Sh = S([
    Ir.and(l({ sessionUpdate: g('user_message_chunk') })),
    Ir.and(l({ sessionUpdate: g('agent_message_chunk') })),
    Ir.and(l({ sessionUpdate: g('agent_thought_chunk') })),
    Bf.and(l({ sessionUpdate: g('tool_call') })),
    fu.and(l({ sessionUpdate: g('tool_call_update') })),
    Vf.and(l({ sessionUpdate: g('plan') })),
    Yf.and(l({ sessionUpdate: g('plan_update') })),
    Qf.and(l({ sessionUpdate: g('plan_removed') })),
    rh.and(l({ sessionUpdate: g('available_commands_update') })),
    oh.and(l({ sessionUpdate: g('current_mode_update') })),
    ih.and(l({ sessionUpdate: g('config_option_update') })),
    sh.and(l({ sessionUpdate: g('session_info_update') })),
    ah.and(l({ sessionUpdate: g('usage_update') })),
    lh.and(l({ sessionUpdate: g('notice') })),
    ph.and(l({ sessionUpdate: g('compaction_update') })),
    fh.and(l({ sessionUpdate: g('compaction_summary_chunk') })),
    wh.and(l({ sessionUpdate: g('subagent_update') })),
    vh.and(l({ sessionUpdate: g('session_message') })),
    kh.and(l({ sessionUpdate: g('session_message_chunk') })),
  ]),
  Gr = l({ sessionId: j, update: Sh, _meta: a(m(c(), h()).nullish(), () => {}) }),
  Wr = l({ elicitationId: gu, _meta: a(m(c(), h()).nullish(), () => {}) }),
  Xr = l({
    state: yu,
    accounts: a(M(wu).optional(), () => []),
    _meta: a(m(c(), h()).nullish(), () => {}),
  }),
  Pu = h(),
  h_ = l({ method: c(), params: S([Gr, Wr, Xr, Pu]).nullish() }),
  $h = l({
    readTextFile: a(J().optional().default(!1), () => !1),
    writeTextFile: a(J().optional().default(!1), () => !1),
    _meta: a(m(c(), h()).nullish(), () => {}),
  }),
  Eh = m(c(), h()),
  Ph = l({ _meta: a(m(c(), h()).nullish(), () => {}) }),
  Oh = l({ boolean: a(Ph.nullish(), () => {}), _meta: a(m(c(), h()).nullish(), () => {}) }),
  Ih = m(c(), h()),
  Zh = l({
    compaction: a(Eh.nullish(), () => {}),
    configOptions: a(Oh.nullish(), () => {}),
    notices: a(Ih.nullish(), () => {}),
    _meta: a(m(c(), h()).nullish(), () => {}),
  }),
  Rh = l({ _meta: a(m(c(), h()).nullish(), () => {}) }),
  Ch = l({ _meta: a(m(c(), h()).nullish(), () => {}) }),
  Th = l({
    terminal: a(J().optional().default(!1), () => !1),
    _meta: a(m(c(), h()).nullish(), () => {}),
  }),
  jh = l({ _meta: a(m(c(), h()).nullish(), () => {}) }),
  Ah = l({ _meta: a(m(c(), h()).nullish(), () => {}) }),
  Nh = l({
    form: a(jh.nullish(), () => {}),
    url: a(Ah.nullish(), () => {}),
    _meta: a(m(c(), h()).nullish(), () => {}),
  }),
  Mh = l({
    fs: a($h.optional().default({ readTextFile: !1, writeTextFile: !1 }), () => ({
      readTextFile: !1,
      writeTextFile: !1,
    })),
    terminal: a(J().optional().default(!1), () => !1),
    session: a(Zh.nullish(), () => {}),
    subagents: a(Rh.nullish(), () => {}),
    plan: a(Ch.nullish(), () => {}),
    auth: a(Th.optional().default({ terminal: !1 }), () => ({ terminal: !1 })),
    elicitation: a(Nh.nullish(), () => {}),
    _meta: a(m(c(), h()).nullish(), () => {}),
  }),
  Yr = l({
    protocolVersion: bu,
    clientCapabilities: a(
      Mh.optional().default({
        fs: { readTextFile: !1, writeTextFile: !1 },
        terminal: !1,
        auth: { terminal: !1 },
      }),
      () => ({ fs: { readTextFile: !1, writeTextFile: !1 }, terminal: !1, auth: { terminal: !1 } }),
    ),
    clientInfo: a(xu.nullish(), () => {}),
    _meta: a(m(c(), h()).nullish(), () => {}),
  }),
  Qr = l({ methodId: Fr, _meta: a(m(c(), h()).nullish(), () => {}) }),
  eo = l({ _meta: a(m(c(), h()).nullish(), () => {}) }),
  to = l({ _meta: a(m(c(), h()).nullish(), () => {}) }),
  Ou = l({ name: c(), value: c(), _meta: a(m(c(), h()).nullish(), () => {}) }),
  Dh = l({
    name: c(),
    url: c(),
    headers: V(Z(Ou), () => []),
    _meta: a(m(c(), h()).nullish(), () => {}),
  }),
  Lh = l({
    name: c(),
    url: c(),
    headers: V(Z(Ou), () => []),
    _meta: a(m(c(), h()).nullish(), () => {}),
  }),
  Uh = l({
    name: c(),
    command: c(),
    args: V(Z(c()), () => []),
    env: V(Z(mu), () => []),
    _meta: a(m(c(), h()).nullish(), () => {}),
  }),
  no = S([
    Dh.and(l({ type: g('http') })),
    Lh.and(l({ type: g('sse') })),
    Or(Uh, 'type', { allowed: ['stdio'] }),
  ]),
  qh = S([g('append'), g('override'), c()]),
  ro = l({ mode: qh, content: Z(ke), _meta: a(m(c(), h()).nullish(), () => {}) }),
  oo = l({
    cwd: c(),
    additionalDirectories: V(Z(c()), () => []).optional(),
    mcpServers: V(Z(no), () => []),
    systemPrompt: ro.nullish(),
    _meta: a(m(c(), h()).nullish(), () => {}),
  }),
  io = l({
    mcpServers: V(Z(no), () => []),
    cwd: c(),
    additionalDirectories: V(Z(c()), () => []).optional(),
    sessionId: j,
    systemPrompt: ro.nullish(),
    _meta: a(m(c(), h()).nullish(), () => {}),
  }),
  so = l({ cwd: c().nullish(), cursor: c().nullish(), _meta: a(m(c(), h()).nullish(), () => {}) }),
  co = l({ sessionId: j, _meta: a(m(c(), h()).nullish(), () => {}) }),
  ao = l({ sessionId: j, title: c(), _meta: a(m(c(), h()).nullish(), () => {}) }),
  uo = l({
    sessionId: j,
    cwd: c(),
    additionalDirectories: V(Z(c()), () => []).optional(),
    mcpServers: V(Z(no), () => []).optional(),
    systemPrompt: ro.nullish(),
    _meta: a(m(c(), h()).nullish(), () => {}),
  }),
  lo = l({ sessionId: j, _meta: a(m(c(), h()).nullish(), () => {}) }),
  po = l({ sessionId: j, modeId: Yt, _meta: a(m(c(), h()).nullish(), () => {}) }),
  fo = ue(
    S([
      l({ type: g('boolean'), value: J() }),
      Or(l({ value: Jr }), 'type', { reserved: ['boolean'] }),
    ]),
    l({ sessionId: j, configId: vu, _meta: a(m(c(), h()).nullish(), () => {}) }),
  ),
  ho = l({ sessionId: j, prompt: Z(ke), _meta: a(m(c(), h()).nullish(), () => {}) }),
  m_ = l({
    id: ve,
    method: c(),
    params: S([Yr, Qr, eo, to, oo, io, so, co, ao, uo, lo, po, fo, ho, _u]).nullish(),
  }),
  Fh = l({ _meta: a(m(c(), h()).nullish(), () => {}) }),
  Hh = l({ content: c(), _meta: a(m(c(), h()).nullish(), () => {}) }),
  Bh = l({ optionId: hu, _meta: a(m(c(), h()).nullish(), () => {}) }),
  Jh = S([l({ outcome: g('cancelled') }), Bh.and(l({ outcome: g('selected') }))]),
  Kh = l({ outcome: Jh, _meta: a(m(c(), h()).nullish(), () => {}) }),
  Vh = l({ terminalId: Fe, _meta: a(m(c(), h()).nullish(), () => {}) }),
  Gh = l({
    exitCode: a(
      ne()
        .gte(0)
        .max(4294967295, { error: 'Invalid value: Expected uint32 to be <= 4294967295' })
        .nullish(),
      () => {},
    ),
    signal: a(c().nullish(), () => {}),
    _meta: a(m(c(), h()).nullish(), () => {}),
  }),
  Wh = l({
    output: c(),
    truncated: J(),
    exitStatus: a(Gh.nullish(), () => {}),
    _meta: a(m(c(), h()).nullish(), () => {}),
  }),
  Xh = l({ _meta: a(m(c(), h()).nullish(), () => {}) }),
  Yh = l({
    exitCode: a(
      ne()
        .gte(0)
        .max(4294967295, { error: 'Invalid value: Expected uint32 to be <= 4294967295' })
        .nullish(),
      () => {},
    ),
    signal: a(c().nullish(), () => {}),
    _meta: a(m(c(), h()).nullish(), () => {}),
  }),
  Qh = l({ _meta: a(m(c(), h()).nullish(), () => {}) }),
  em = S([c(), re(), me(), J(), Z(c())]),
  tm = l({ content: m(c(), em).nullish() }),
  nm = Oe(
    ue(
      S([
        tm.and(l({ action: g('accept') })),
        l({ action: g('decline') }),
        l({ action: g('cancel') }),
        Pe(l({ action: c() }), 'action', ['accept', 'cancel', 'decline']),
      ]),
      l({ _meta: a(m(c(), h()).nullish(), () => {}) }),
    ),
    'action',
    ['accept', 'cancel', 'decline'],
  ),
  z_ = S([
    l({ id: ve, result: S([Fh, Hh, Kh, Vh, Wh, Xh, Yh, Qh, nm, Su]) }),
    l({ id: ve, error: Kr }),
  ]),
  mo = l({ sessionId: j, _meta: a(m(c(), h()).nullish(), () => {}) }),
  g_ = l({ method: c(), params: S([mo, Pu]).nullish() }),
  __ = l({ requestId: ve, _meta: a(m(c(), h()).nullish(), () => {}) });
function Qt(e, t) {
  return e ? (typeof e == 'function' ? e(t) : e.parse(t)) : t;
}
function Iu(e) {
  let t = new WeakMap();
  return {
    parseAndShare(n) {
      let r = e.parse(n);
      return (t.set(n, r), r);
    },
    parse(n) {
      return t.get(n) ?? e.parse(n);
    },
  };
}
function zo(e, t, n, r, o, i) {
  let s = async (u, d, p, f) => {
    try {
      let _ = await r(n(u, p, d.signal, d.id, f)),
        x = o ? o(_) : _;
      (i?.beforeResponse(u, x, p), await d.respond(x));
    } catch (_) {
      throw (i?.onError(p, _), _);
    }
  };
  t.method === '*'
    ? e.withFallbackHandler({
        handleMessage: async (u, d) =>
          u.kind !== 'request' ? H.no(u) : (await s(u.params, u.responder, d, u.method), H.yes()),
      })
    : e.onReceiveRequest(
        t.method,
        (u) => Qt(t.params, u),
        (u, d, p) => s(u, d, p, t.method),
      );
}
function go(e, t, n, r) {
  t.method === '*'
    ? e.withFallbackHandler({
        handleMessage: async (o, i) =>
          o.kind !== 'notification'
            ? H.no(o)
            : (await r(n(o.params, i, i.signal, o.method)), H.yes()),
      })
    : e.onReceiveNotification(
        t.method,
        (o) => Qt(t.params, o),
        (o, i) => r(n(o, i, i.signal, t.method)),
      );
}
var Zu = Symbol('connectionContextOf');
var Ru = new WeakSet();
function om(e) {
  return {
    handleMessage(t, n) {
      if (t.kind !== 'request' || !e() || Ru.has(n)) return H.no(t);
      if (t.method !== P.initialize)
        return t.responder
          .respondWithError(
            A.invalidRequest(void 0, `ACP connection must be initialized before '${t.method}'`),
          )
          .then(() => H.yes());
      let { responder: r } = t;
      return H.no({
        ...t,
        responder: new He(
          r.id,
          (o) => ('result' in o && Ru.add(n), r.respondWithResult(o)),
          r.signal,
        ),
      });
    },
    describe: () => 'agent-initialization',
  };
}
function ce(e) {
  return e ?? {};
}
function ju(e) {
  return typeof e == 'object' && e !== null && 'readable' in e && 'writable' in e;
}
function Au() {
  let e = new TransformStream(),
    t = new TransformStream();
  return [
    { readable: t.readable, writable: e.writable },
    { readable: e.readable, writable: t.writable },
  ];
}
var Nu = Symbol('startActiveSession'),
  rn = class {
    cx;
    currentRequestId;
    constructor(t, n) {
      ((this.cx = t), (this.currentRequestId = n));
    }
    get requestId() {
      return this.currentRequestId;
    }
    get connectionContext() {
      return this.cx;
    }
    [Zu]() {
      return this.cx;
    }
    sendRequest(t, n, r, o) {
      return this.cx.sendRequest(t, n, r, o);
    }
    sendNotification(t, n) {
      return this.cx.sendNotification(t, n);
    }
    addDynamicHandler(t) {
      return this.cx.addDynamicHandler(t);
    }
  },
  pt = class e extends rn {
    constructor(t, n) {
      super(t, n);
    }
    static create(t, n) {
      return new e(t, n);
    }
    async createTerminal(t, n) {
      let r = await this.request(O.terminal_create, t, n);
      return So.create(r.terminalId, t.sessionId, this.connectionContext);
    }
    request(t, n, r) {
      let o = qu[t];
      return this.sendRequest(t, n, o?.mapResponse, r);
    }
    notify(t, n) {
      return this.sendNotification(t, n);
    }
  },
  ft = class e extends rn {
    constructor(t, n) {
      super(t, n);
    }
    static create(t, n) {
      return new e(t, n);
    }
    [Nu](t, n) {
      return this.sendRequest(P.session_new, t, (r) => this.attachSession(r), n);
    }
    buildSession(t) {
      return typeof t == 'string'
        ? sn.create(this, { cwd: t, mcpServers: [] })
        : sn.create(this, t);
    }
    attachSession(t) {
      let n = new xo(),
        r = this.connectionContext.signal,
        o = () => {
          n.fail(r.reason ?? new Error('ACP connection closed'));
        };
      r.aborted ? o() : r.addEventListener('abort', o);
      let i = Fu(this.connectionContext).attach(t, n),
        s = new Ie(() => {
          r.removeEventListener('abort', o);
        });
      return yo.create(this, t, n, [i, s]);
    }
    request(t, n, r) {
      let o = Uu[t];
      return Zo(t, this.sendRequest(t, n, o?.mapResponse, r), () =>
        o?.mapResponse ? o.mapResponse({}) : {},
      );
    }
    notify(t, n) {
      return this.sendNotification(t, n);
    }
  },
  on = class {
    connection;
    constructor(t) {
      this.connection = t;
    }
    get signal() {
      return this.connection.signal;
    }
    get closed() {
      return this.connection.closed;
    }
    close(t) {
      this.connection.close(t);
    }
  },
  _o = class extends on {
    connectHandlers;
    client;
    didStartConnectHandlers = !1;
    constructor(t, n = []) {
      (super(t), (this.connectHandlers = n), (this.client = pt.create(t.getContext())));
    }
    startConnectHandlers() {
      this.didStartConnectHandlers ||
        ((this.didStartConnectHandlers = !0), un(this, this.connectHandlers));
    }
  },
  bo = class extends on {
    connectHandlers;
    agent;
    didStartConnectHandlers = !1;
    constructor(t, n = []) {
      (super(t), (this.connectHandlers = n), (this.agent = ft.create(t.getContext())));
    }
    startConnectHandlers() {
      this.didStartConnectHandlers ||
        ((this.didStartConnectHandlers = !0), un(this, this.connectHandlers));
    }
  };
function Mu(e, t = []) {
  return new _o(e, t);
}
function Du(e, t = []) {
  return new bo(e, t);
}
var xo = class {
  values = [];
  waiters = [];
  failed = !1;
  failure;
  enqueue(t) {
    if (this.failed) return;
    let n = this.waiters.shift();
    n ? n.resolve(t) : this.values.push({ kind: 'value', value: t });
  }
  reject(t) {
    if (!this.failed) {
      if (this.waiters.length > 0) {
        for (let n of this.waiters.splice(0)) n.reject(t);
        return;
      }
      this.values.push({ kind: 'error', error: t });
    }
  }
  clearErrors() {
    this.values = this.values.filter((t) => t.kind === 'value');
  }
  fail(t) {
    if (!this.failed) {
      ((this.failed = !0), (this.failure = t));
      for (let n of this.waiters.splice(0)) n.reject(t);
    }
  }
  next() {
    if (this.values.length > 0) {
      let t = this.values.shift();
      return t.kind === 'error' ? Promise.reject(t.error) : Promise.resolve(t.value);
    }
    return this.failed
      ? Promise.reject(this.failure)
      : new Promise((t, n) => {
          this.waiters.push({ resolve: t, reject: n });
        });
  }
};
function Cu(e) {
  return {
    ...e,
    additionalDirectories: e.additionalDirectories ? [...e.additionalDirectories] : void 0,
    mcpServers: [...e.mcpServers],
  };
}
var sn = class e {
    cx;
    request;
    constructor(t, n) {
      ((this.cx = t), (this.request = Cu(n)));
    }
    static create(t, n) {
      return new e(t, n);
    }
    toRequest() {
      return Cu(this.request);
    }
    withAdditionalDirectories(t) {
      return ((this.request = { ...this.request, additionalDirectories: [...t] }), this);
    }
    withMcpServer(t) {
      return (
        (this.request = { ...this.request, mcpServers: [...this.request.mcpServers, t] }),
        this
      );
    }
    async start(t) {
      return this.cx[Nu](this.toRequest(), t);
    }
    async withSession(t) {
      let n = await this.start();
      try {
        return await t(n);
      } finally {
        n.dispose();
      }
    }
  },
  yo = class e {
    cx;
    sessionResponse;
    updates;
    registrations;
    constructor(t, n, r, o) {
      ((this.cx = t), (this.sessionResponse = n), (this.updates = r), (this.registrations = o));
    }
    static create(t, n, r, o) {
      return new e(t, n, r, o);
    }
    get sessionId() {
      return this.sessionResponse.sessionId;
    }
    get modes() {
      return this.sessionResponse.modes;
    }
    get meta() {
      return this.sessionResponse._meta;
    }
    get newSessionResponse() {
      return this.sessionResponse;
    }
    prompt(t, n) {
      this.updates.clearErrors();
      let r = this.cx.request(
        P.session_prompt,
        { sessionId: this.sessionId, prompt: this.promptBlocks(t) },
        n,
      );
      return (
        r.then(
          (o) => {
            this.updates.enqueue({ kind: 'stop', response: o, stopReason: o.stopReason });
          },
          (o) => {
            this.updates.reject(o);
          },
        ),
        r
      );
    }
    nextUpdate() {
      return this.updates.next();
    }
    async readText() {
      let t = '';
      for (;;) {
        let n = await this.nextUpdate();
        if (n.kind === 'stop') return t;
        let { update: r } = n;
        r.sessionUpdate === 'agent_message_chunk' &&
          r.content.type === 'text' &&
          (t += r.content.text);
      }
    }
    dispose() {
      for (let t of this.registrations.splice(0)) t.dispose();
      this.updates.fail(new Error('Active session disposed'));
    }
    [Symbol.dispose]() {
      this.dispose();
    }
    promptBlocks(t) {
      return typeof t == 'string' ? [{ type: 'text', text: t }] : Array.isArray(t) ? t : [t];
    }
  };
function L(e, t, n) {
  return { method: e, params: (r) => Qt(t, r ?? {}), mapResponse: n };
}
function en(e, t) {
  return { method: e, params: t };
}
function an(e) {
  let t = {};
  for (let n of Object.values(e)) t[n.method] = n;
  return t;
}
var im = {
    initialize: L(P.initialize, Yr),
    newSession: L(P.session_new, oo),
    loadSession: L(P.session_load, io, ce),
    listSessions: L(P.session_list, so),
    deleteSession: L(P.session_delete, co, ce),
    setSessionTitle: L(P.session_set_title, ao),
    resumeSession: L(P.session_resume, uo),
    closeSession: L(P.session_close, lo, ce),
    setSessionMode: L(P.session_set_mode, po, ce),
    setSessionConfigOption: L(P.session_set_config_option, fo),
    authenticate: L(P.authenticate, Qr, ce),
    logout: L(P.logout, eo, ce),
    authStatus: L(P.auth_status, to, (e) => Hr.parse(e)),
    prompt: L(P.session_prompt, ho),
  },
  sm = { cancel: en(P.session_cancel, mo) },
  cm = {
    requestPermission: L(O.session_request_permission, Tr),
    writeTextFile: L(O.fs_write_text_file, Zr, ce),
    readTextFile: L(O.fs_read_text_file, Rr),
    createTerminal: L(O.terminal_create, jr),
    terminalOutput: L(O.terminal_output, Ar),
    releaseTerminal: L(O.terminal_release, Nr, ce),
    waitForTerminalExit: L(O.terminal_wait_for_exit, Mr),
    killTerminal: L(O.terminal_kill, Dr, ce),
    createElicitation: L(O.elicitation_create, qr),
  },
  Lu = Iu(Gr),
  am = {
    sessionUpdate: en(O.session_update, Lu),
    completeElicitation: en(O.elicitation_complete, Wr),
    authStatusUpdate: en(O.auth_status_update, Xr),
  },
  Uu = an(im),
  um = an(sm),
  qu = an(cm),
  lm = an(am);
function dm(e, t, n, r, o) {
  return { method: o, params: e, requestId: r, signal: n, client: t };
}
function pm(e, t, n, r) {
  return { method: r, params: e, signal: n, client: t };
}
function fm(e, t, n, r, o) {
  return { method: o, params: e, requestId: r, signal: n, agent: t };
}
function hm(e, t, n, r) {
  return { method: r, params: e, signal: n, agent: t };
}
var wo = class {
    activeSessions = new Map();
    handleMessage(t) {
      if (t.kind !== 'notification' || t.method !== O.session_update) return H.no(t);
      let n = Lu.parseAndShare(t.params),
        r = { kind: 'session_update', notification: n, update: n.update },
        o = this.activeSessions.get(n.sessionId);
      if (o && o.size > 0) for (let i of o) i.enqueue(r);
      return H.no(t);
    }
    attach(t, n) {
      let r = this.activeSessions.get(t.sessionId) ?? new Set();
      return (
        r.add(n),
        this.activeSessions.set(t.sessionId, r),
        new Ie(() => {
          (r.delete(n), r.size === 0 && this.activeSessions.delete(t.sessionId));
        })
      );
    }
  },
  Tu = new WeakMap();
function Fu(e) {
  let t = Tu.get(e);
  return (t || ((t = new wo()), Tu.set(e, t)), t);
}
function un(e, t) {
  for (let n of t) {
    let r;
    try {
      r = n(e);
    } catch (o) {
      throw (e.close(o), o);
    }
    Promise.resolve(r).catch((o) => {
      e.close(o);
    });
  }
}
var cn = Symbol('appBuilder'),
  tn = Symbol('runAgentConnectHandlers'),
  nn = Symbol('runClientConnectHandlers');
function mm(e) {
  return new vo(e);
}
var vo = class {
  builder = Ze.builder();
  connectHandlers = [];
  fallbackKinds = new Set();
  hasInitializeHandler = !1;
  constructor(t = {}) {
    (this.builder.withHandler(om(() => this.hasInitializeHandler)),
      t.name && this.builder.name(t.name));
  }
  [cn]() {
    return this.builder;
  }
  [tn](t) {
    un(t, this.connectHandlers);
  }
  connect(t, n = {}) {
    return this.connectConnection(t, n).connection;
  }
  connectWith(t, n) {
    let { rawConnection: r, connection: o } = this.connectConnection(t);
    return r.runUntil(() => n(o.client));
  }
  onConnect(t) {
    return (this.connectHandlers.push(t), this);
  }
  onRequest(t, n, r) {
    if (t === '*') {
      if (r) throw new Error('Wildcard handlers receive raw params; omit the parser.');
      if (this.fallbackKinds.has('request'))
        throw new Error('A request fallback is already registered.');
      return (this.fallbackKinds.add('request'), this.request({ method: t }, n));
    }
    if (r) return this.request({ method: t, params: n }, r);
    let o = Uu[t];
    if (!o)
      throw new Error(
        `Unknown ACP request method '${t}'. Pass a params parser for custom methods.`,
      );
    return (t === P.initialize && (this.hasInitializeHandler = !0), this.request(o, n));
  }
  onNotification(t, n, r) {
    if (t === '*') {
      if (r) throw new Error('Wildcard handlers receive raw params; omit the parser.');
      if (this.fallbackKinds.has('notification'))
        throw new Error('A notification fallback is already registered.');
      return (this.fallbackKinds.add('notification'), this.notification({ method: t }, n));
    }
    if (r) return this.notification({ method: t, params: n }, r);
    let o = um[t];
    if (!o)
      throw new Error(
        `Unknown ACP notification method '${t}'. Pass a params parser for custom methods.`,
      );
    return this.notification(o, n);
  }
  request(t, n) {
    return (
      zo(this.builder, t, (r, o, i, s, u) => dm(r, pt.create(o, s), i, s, u), n, t.mapResponse),
      this
    );
  }
  notification(t, n) {
    return (go(this.builder, t, (r, o, i, s) => pm(r, pt.create(o), i, s), n), this);
  }
  connectConnection(t, n = {}) {
    if (ju(t)) {
      let d = this.openStreamConnection(t);
      return (n.deferConnectHandlers || this[tn](d.connection), d);
    }
    let [r, o] = Au(),
      i = t[cn]().connect(o),
      s = Du(i),
      u = this.openStreamConnection(r);
    (u.rawConnection.closed.then(() => i.closeFromPeer()),
      i.closed.then(() => u.rawConnection.closeFromPeer()));
    try {
      (t[nn](s), this[tn](u.connection));
    } catch (d) {
      throw (s.close(d), u.connection.close(d), d);
    }
    return u;
  }
  openStreamConnection(t) {
    let n = this.builder.connect(t);
    return { rawConnection: n, connection: Mu(n, this.connectHandlers) };
  }
};
function zm(e) {
  return new ko(e);
}
var ko = class {
    builder = Ze.builder();
    connectHandlers = [];
    fallbackKinds = new Set();
    constructor(t = {}) {
      (t.name && this.builder.name(t.name),
        this.builder.withHandler({
          handleMessage: (n, r) => Fu(r).handleMessage(n),
          describe: () => 'client-session-update-router',
        }));
    }
    [cn]() {
      return this.builder;
    }
    [nn](t) {
      un(t, this.connectHandlers);
    }
    connect(t) {
      return this.connectConnection(t).connection;
    }
    connectWith(t, n) {
      let { rawConnection: r, connection: o } = this.connectConnection(t);
      return r.runUntil(() => n(o.agent));
    }
    onConnect(t) {
      return (this.connectHandlers.push(t), this);
    }
    onRequest(t, n, r) {
      if (t === '*') {
        if (r) throw new Error('Wildcard handlers receive raw params; omit the parser.');
        if (this.fallbackKinds.has('request'))
          throw new Error('A request fallback is already registered.');
        return (this.fallbackKinds.add('request'), this.request({ method: t }, n));
      }
      if (r) return this.request({ method: t, params: n }, r);
      let o = qu[t];
      if (!o)
        throw new Error(
          `Unknown ACP request method '${t}'. Pass a params parser for custom methods.`,
        );
      return this.request(o, n);
    }
    onNotification(t, n, r) {
      if (t === '*') {
        if (r) throw new Error('Wildcard handlers receive raw params; omit the parser.');
        if (this.fallbackKinds.has('notification'))
          throw new Error('A notification fallback is already registered.');
        return (this.fallbackKinds.add('notification'), this.notification({ method: t }, n));
      }
      if (r) return this.notification({ method: t, params: n }, r);
      let o = lm[t];
      if (!o)
        throw new Error(
          `Unknown ACP notification method '${t}'. Pass a params parser for custom methods.`,
        );
      return this.notification(o, n);
    }
    request(t, n) {
      return (
        zo(this.builder, t, (r, o, i, s, u) => fm(r, ft.create(o, s), i, s, u), n, t.mapResponse),
        this
      );
    }
    notification(t, n) {
      return (go(this.builder, t, (r, o, i, s) => hm(r, ft.create(o), i, s), n), this);
    }
    connectConnection(t) {
      if (ju(t)) {
        let u = this.openStreamConnection(t);
        return (this[nn](u.connection), u);
      }
      let [n, r] = Au(),
        o = t[cn]().connect(r),
        i = Mu(o),
        s = this.openStreamConnection(n);
      (s.rawConnection.closed.then(() => o.closeFromPeer()),
        o.closed.then(() => s.rawConnection.closeFromPeer()));
      try {
        (t[tn](i), this[nn](s.connection));
      } catch (u) {
        throw (i.close(u), s.connection.close(u), u);
      }
      return s;
    }
    openStreamConnection(t) {
      let n = this.builder.connect(t);
      return { rawConnection: n, connection: Du(n, this.connectHandlers) };
    }
  },
  So = class e {
    id;
    sessionId;
    connection;
    constructor(t, n, r) {
      ((this.id = t), (this.sessionId = n), (this.connection = r));
    }
    static create(t, n, r) {
      return new e(t, n, r);
    }
    currentOutput() {
      return this.connection.sendRequest(O.terminal_output, {
        sessionId: this.sessionId,
        terminalId: this.id,
      });
    }
    waitForExit() {
      return this.connection.sendRequest(O.terminal_wait_for_exit, {
        sessionId: this.sessionId,
        terminalId: this.id,
      });
    }
    kill() {
      return this.connection.sendRequest(
        O.terminal_kill,
        { sessionId: this.sessionId, terminalId: this.id },
        ce,
      );
    }
    release() {
      return this.connection.sendRequest(
        O.terminal_release,
        { sessionId: this.sessionId, terminalId: this.id },
        ce,
      );
    }
    async [Symbol.asyncDispose]() {
      await this.release();
    }
  };
var Hu = {
  agent: {
    initialize: P.initialize,
    authenticate: P.authenticate,
    logout: P.logout,
    auth: { status: P.auth_status },
    session: {
      new: P.session_new,
      load: P.session_load,
      list: P.session_list,
      delete: P.session_delete,
      setTitle: P.session_set_title,
      resume: P.session_resume,
      close: P.session_close,
      setMode: P.session_set_mode,
      setConfigOption: P.session_set_config_option,
      prompt: P.session_prompt,
      cancel: P.session_cancel,
    },
  },
  client: {
    session: { requestPermission: O.session_request_permission, update: O.session_update },
    fs: { writeTextFile: O.fs_write_text_file, readTextFile: O.fs_read_text_file },
    terminal: {
      create: O.terminal_create,
      output: O.terminal_output,
      release: O.terminal_release,
      waitForExit: O.terminal_wait_for_exit,
      kill: O.terminal_kill,
    },
    elicitation: { create: O.elicitation_create, complete: O.elicitation_complete },
    auth: { statusUpdate: O.auth_status_update },
  },
  protocol: { cancelRequest: _n.cancel_request },
};
function gm(e, t, n) {
  return To(e, t, n);
}
export {
  jo as PROTOCOL_VERSION,
  A as RequestError,
  mm as agent,
  zm as client,
  Hu as methods,
  gm as ndJsonStream,
};
