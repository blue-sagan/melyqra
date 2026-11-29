/*! Melyqra Pay embedded checkout · v1
 *
 * <script src="https://melyqra.melyqratech.site/embed.js"></script>
 *
 *   // Inline: render the checkout inside an element on your page.
 *   MelyqraCheckout.mount('cs_test_…', '#checkout', { onPaid, onStatus, onFailed })
 *
 *   // Pop-over: open the checkout in a modal over your page.
 *   MelyqraCheckout.open('cs_test_…', { onPaid, onClose })
 *
 *   // Full page: send the shopper to the hosted page (uses the session's return_url).
 *   MelyqraCheckout.redirect('cs_test_…')
 *
 * Create the session on YOUR server (POST /checkout-sessions with your secret
 * API key and `embed_origin` set to this page's origin). Never put the secret
 * key in browser code. `onPaid` is a UX signal: confirm the payment on your
 * server (signed webhook or GET /checkout-sessions/<id>) before fulfilling.
 */
(function () {
  'use strict'
  if (window.MelyqraCheckout && window.MelyqraCheckout.version) return

  var SOURCE = 'melyqra-checkout'
  var SESSION_RE = /^cs_(test|live)_[A-Za-z0-9_-]{32,64}$/
  var script = document.currentScript
  var CHECKOUT_ORIGIN = (function () {
    try { if (script && script.src) return new URL(script.src).origin } catch (e) { /* fall through */ }
    return 'https://melyqra.melyqratech.site'
  })()

  function checkoutUrl(sessionId) {
    if (typeof sessionId !== 'string' || !SESSION_RE.test(sessionId)) throw new Error('MelyqraCheckout: invalid checkout session id')
    return CHECKOUT_ORIGIN + '/checkout/' + sessionId
  }

  function resolveContainer(target) {
    var node = typeof target === 'string' ? document.querySelector(target) : target
    if (!node || !node.appendChild) throw new Error('MelyqraCheckout: container not found')
    return node
  }

  function createFrame(sessionId) {
    var iframe = document.createElement('iframe')
    iframe.src = checkoutUrl(sessionId)
    iframe.title = 'Melyqra Pay secure checkout'
    iframe.setAttribute('allowtransparency', 'true')
    iframe.setAttribute('referrerpolicy', 'strict-origin-when-cross-origin')
    iframe.style.cssText = 'display:block;width:100%;max-width:440px;height:520px;border:0;margin:0 auto;background:transparent;color-scheme:light;transition:height .15s ease'
    return iframe
  }

  // Only messages from the Melyqra checkout origin, from this exact iframe,
  // about this exact session are accepted.
  function listen(iframe, sessionId, options) {
    function onMessage(event) {
      if (event.origin !== CHECKOUT_ORIGIN || event.source !== iframe.contentWindow) return
      var data = event.data
      if (!data || data.source !== SOURCE || data.version !== 1 || data.session_id !== sessionId) return
      if (data.type === 'resize' && typeof data.height === 'number' && data.height > 0 && data.height < 4000) {
        iframe.style.height = Math.ceil(data.height) + 'px'
        return
      }
      if ((data.type === 'ready' || data.type === 'status') && typeof options.onStatus === 'function') options.onStatus(data.status, data)
      if (data.type === 'paid' && typeof options.onPaid === 'function') options.onPaid({ session_id: sessionId, mpesa_receipt: data.mpesa_receipt || null })
      if (data.type === 'failed' && typeof options.onFailed === 'function') options.onFailed({ session_id: sessionId, status: data.status, result_code: data.result_code })
    }
    window.addEventListener('message', onMessage)
    return function () { window.removeEventListener('message', onMessage) }
  }

  function mount(sessionId, target, options) {
    options = options || {}
    var container = resolveContainer(target)
    var iframe = createFrame(sessionId)
    var stop = listen(iframe, sessionId, options)
    container.appendChild(iframe)
    return {
      iframe: iframe,
      destroy: function () { stop(); if (iframe.parentNode) iframe.parentNode.removeChild(iframe) },
    }
  }

  function open(sessionId, options) {
    options = options || {}
    var previousFocus = document.activeElement
    var overlay = document.createElement('div')
    overlay.setAttribute('role', 'dialog')
    overlay.setAttribute('aria-modal', 'true')
    overlay.setAttribute('aria-label', 'Secure checkout')
    overlay.style.cssText = 'position:fixed;inset:0;z-index:2147483646;background:rgba(9,20,45,.62);display:flex;align-items:flex-start;justify-content:center;overflow-y:auto;padding:5vh 12px;box-sizing:border-box'
    var panel = document.createElement('div')
    panel.style.cssText = 'position:relative;width:100%;max-width:440px;margin:auto 0'
    var close = document.createElement('button')
    close.type = 'button'
    close.setAttribute('aria-label', 'Close checkout')
    close.innerHTML = '&times;'
    close.style.cssText = 'position:absolute;top:-14px;right:-6px;z-index:1;width:36px;height:36px;border-radius:50%;border:0;background:#fff;color:#01205d;font:700 22px/36px system-ui,sans-serif;box-shadow:0 4px 14px rgba(0,0,0,.25);cursor:pointer'
    var iframe = createFrame(sessionId)
    var paid = false
    var userOnPaid = options.onPaid
    var stop = listen(iframe, sessionId, {
      onStatus: options.onStatus,
      onFailed: options.onFailed,
      onPaid: function (result) {
        paid = true
        if (typeof userOnPaid === 'function') userOnPaid(result)
        if (options.closeOnPaid !== false) setTimeout(dismiss, 2500)
      },
    })
    var previousOverflow = document.documentElement.style.overflow
    function onKey(event) { if (event.key === 'Escape') dismiss() }
    function dismiss() {
      if (!overlay.parentNode) return
      stop()
      document.removeEventListener('keydown', onKey)
      overlay.parentNode.removeChild(overlay)
      document.documentElement.style.overflow = previousOverflow
      if (previousFocus && previousFocus.focus) previousFocus.focus()
      if (typeof options.onClose === 'function') options.onClose({ session_id: sessionId, paid: paid })
    }
    close.addEventListener('click', dismiss)
    overlay.addEventListener('click', function (event) { if (event.target === overlay) dismiss() })
    document.addEventListener('keydown', onKey)
    panel.appendChild(close)
    panel.appendChild(iframe)
    overlay.appendChild(panel)
    document.body.appendChild(overlay)
    document.documentElement.style.overflow = 'hidden'
    close.focus()
    return { iframe: iframe, close: dismiss }
  }

  function redirect(sessionId) {
    window.location.assign(checkoutUrl(sessionId))
  }

  window.MelyqraCheckout = { version: 1, origin: CHECKOUT_ORIGIN, url: checkoutUrl, mount: mount, open: open, redirect: redirect }
})()
