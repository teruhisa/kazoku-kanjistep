/**
 * Single-responsibility client helper: Camera QR Scanner (`BarcodeDetector` + `getUserMedia`)
 * with monotonic cancellation tokens (zero track leaks or overlapping-session clobbering),
 * live video re-attachment across DOM re-renders (both while starting and active),
 * and graceful fallback messaging.
 */

export function isCameraQrScanSupported() {
  return Boolean(
    typeof navigator !== 'undefined' &&
      navigator.mediaDevices &&
      typeof navigator.mediaDevices.getUserMedia === 'function' &&
      typeof globalThis.BarcodeDetector === 'function'
  );
}

function stopMediaStream(mediaStream) {
  if (!mediaStream) return;
  try {
    for (const track of mediaStream.getTracks()) {
      track.stop();
    }
  } catch {
    // ignore stop errors
  }
}

export function createQrScannerController() {
  let stream = null;
  let active = false;
  let starting = false;
  let sessionToken = 0;
  let timerId = null;
  let boundVideoEl = null;

  function stop() {
    sessionToken += 1;
    active = false;
    starting = false;
    if (timerId !== null) {
      clearTimeout(timerId);
      timerId = null;
    }
    stopMediaStream(stream);
    stream = null;
    if (boundVideoEl) {
      try {
        boundVideoEl.pause?.();
        boundVideoEl.srcObject = null;
      } catch {
        // ignore
      }
      boundVideoEl = null;
    }
  }

  function attachVideo(videoEl) {
    if (!videoEl || (!starting && !active)) return false;
    if (boundVideoEl === videoEl && (!stream || videoEl.srcObject === stream)) return true;
    boundVideoEl = videoEl;
    if (stream) {
      videoEl.srcObject = stream;
      videoEl.setAttribute('playsinline', 'true');
      videoEl.muted = true;
      try {
        Promise.resolve(videoEl.play?.()).catch(() => {});
      } catch {
        // ignore play rejection
      }
    }
    return true;
  }

  async function start({ videoEl, onDetected, onStatus, onError, lang = 'ja' } = {}) {
    stop();
    const myToken = sessionToken;
    const isEn = lang === 'en';

    if (!isCameraQrScanSupported()) {
      const msg = isEn
        ? 'In-app camera QR scanning is not supported in this browser. Please scan with your iPhone/iPad Camera app, or paste the URL / family code below.'
        : 'このブラウザではアプリ内カメラQR読み取りに対応していません。iPhone/iPadの標準カメラでQRを読み取るか、URL・家族コードを入力欄に貼り付けてください。';
      onError?.(msg);
      return { started: false, reason: 'unsupported', message: msg };
    }

    if (!videoEl) {
      const msg = isEn
        ? 'Could not find the camera video preview element.'
        : 'カメラ映像の表示先が見つかりませんでした。';
      onError?.(msg);
      return { started: false, reason: 'no_video', message: msg };
    }

    let detector;
    try {
      detector = new globalThis.BarcodeDetector({ formats: ['qr_code'] });
    } catch {
      const msg = isEn
        ? 'QR code detection is unavailable in this browser. Please use your device Camera app or paste the URL below.'
        : 'QRコード検出機能が利用できません。標準カメラでQRを読み取るか、URLを入力欄に貼り付けてください。';
      onError?.(msg);
      return { started: false, reason: 'detector_unavailable', message: msg };
    }

    starting = true;
    boundVideoEl = videoEl;
    let acquiredStream = null;
    try {
      onStatus?.(isEn ? 'Starting camera…' : 'カメラを起動しています…');
      acquiredStream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' } },
        audio: false,
      });
    } catch {
      if (myToken !== sessionToken) {
        return { started: false, reason: 'cancelled' };
      }
      starting = false;
      boundVideoEl = null;
      const msg = isEn
        ? 'Camera permission was denied. Please allow camera access or paste the URL / family code below.'
        : 'カメラの許可が得られませんでした。カメラを許可するか、URL・家族コードを入力欄に貼り付けてください。';
      onError?.(msg);
      return { started: false, reason: 'permission_denied', message: msg };
    }

    // Cancelled or superseded while getUserMedia was pending -> release ONLY acquiredStream
    if (myToken !== sessionToken) {
      stopMediaStream(acquiredStream);
      return { started: false, reason: 'cancelled' };
    }

    stream = acquiredStream;
    const targetVideo = boundVideoEl || videoEl;
    boundVideoEl = targetVideo;
    targetVideo.srcObject = stream;
    targetVideo.setAttribute('playsinline', 'true');
    targetVideo.muted = true;
    try {
      await targetVideo.play();
    } catch {
      // play may reject on synthetic test environments; continue loop cleanly
    }

    if (myToken !== sessionToken) {
      stopMediaStream(acquiredStream);
      if (stream === acquiredStream) {
        stream = null;
      }
      return { started: false, reason: 'cancelled' };
    }

    // Re-attach if a DOM re-render swapped boundVideoEl while targetVideo.play() was awaiting
    if (boundVideoEl && boundVideoEl !== targetVideo && boundVideoEl.srcObject !== stream) {
      boundVideoEl.srcObject = stream;
      boundVideoEl.setAttribute('playsinline', 'true');
      boundVideoEl.muted = true;
      try {
        Promise.resolve(boundVideoEl.play?.()).catch(() => {});
      } catch {
        // ignore
      }
    }

    starting = false;
    active = true;
    onStatus?.(
      isEn
        ? 'Point the camera at the QR code'
        : 'QRコードをカメラ枠の中央にかざしてください'
    );

    async function tick() {
      if (!active || myToken !== sessionToken || !boundVideoEl) return;
      try {
        if (boundVideoEl.isConnected !== false && boundVideoEl.readyState >= 2) {
          const codes = await detector.detect(boundVideoEl);
          if (!active || myToken !== sessionToken) return;
          if (Array.isArray(codes) && codes.length > 0) {
            const rawValue = String(codes[0]?.rawValue || '').trim();
            if (rawValue) {
              stop();
              onDetected?.(rawValue);
              return;
            }
          }
        }
      } catch {
        // transient frame decode error; retry on next tick
      }
      if (active && myToken === sessionToken) {
        timerId = setTimeout(() => {
          void tick();
        }, 180);
      }
    }

    timerId = setTimeout(() => {
      void tick();
    }, 180);

    return { started: true };
  }

  return {
    start,
    stop,
    attachVideo,
    isActive: () => active,
    isStarting: () => starting,
    isBusy: () => active || starting,
    isSupported: isCameraQrScanSupported,
  };
}
