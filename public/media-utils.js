/* 媒体压缩工具：图片≤800x800，视频≤1024x720（浏览器端压缩，失败时返回原文件） */
(function () {
  function loadImage(file) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(file);
      var img = new Image();
      img.onload = function () { resolve({ img: img, url: url }); };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error('img')); };
      img.src = url;
    });
  }
  function canvasToBlob(canvas, mime, q) {
    return new Promise(function (resolve) { canvas.toBlob(resolve, mime, q); });
  }
  async function compressImage(file) {
    try {
      var r = await loadImage(file);
      var w = r.img.naturalWidth, h = r.img.naturalHeight;
      if (w <= 800 && h <= 800) { URL.revokeObjectURL(r.url); return file; }
      var scale = Math.min(800 / w, 800 / h);
      var nw = Math.round(w * scale), nh = Math.round(h * scale);
      var canvas = document.createElement('canvas');
      canvas.width = nw; canvas.height = nh;
      canvas.getContext('2d').drawImage(r.img, 0, 0, nw, nh);
      URL.revokeObjectURL(r.url);
      var isPng = /\.png$/i.test(file.name);
      var mime = isPng ? 'image/png' : 'image/jpeg';
      var blob = await canvasToBlob(canvas, mime, 0.85);
      if (!blob) return file;
      return new File([blob], isPng ? 'compressed.png' : 'compressed.jpg', { type: mime });
    } catch (e) { return file; }
  }
  function loadVideo(file) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(file);
      var v = document.createElement('video');
      v.preload = 'metadata';
      v.onloadedmetadata = function () { resolve({ v: v, url: url }); };
      v.onerror = function () { URL.revokeObjectURL(url); reject(new Error('vid')); };
      v.src = url;
    });
  }
  async function compressVideo(file) {
    try {
      var r = await loadVideo(file);
      var v = r.v;
      var w = v.videoWidth, h = v.videoHeight;
      if (!w || !h) { URL.revokeObjectURL(r.url); return file; }
      if (w <= 1024 && h <= 720) { URL.revokeObjectURL(r.url); return file; }
      if (typeof MediaRecorder === 'undefined' || !MediaRecorder.isTypeSupported || !MediaRecorder.isTypeSupported('video/mp4')) {
        URL.revokeObjectURL(r.url);
        return file;
      }
      var scale = Math.min(1024 / w, 720 / h);
      var nw = Math.round(w * scale), nh = Math.round(h * scale);
      var canvas = document.createElement('canvas');
      canvas.width = nw; canvas.height = nh;
      var ctx = canvas.getContext('2d');
      var stream;
      try { stream = v.captureStream(30); } catch (e) {}
      if (!stream) { URL.revokeObjectURL(r.url); return file; }
      var cstream = canvas.captureStream(30);
      stream.getAudioTracks().forEach(function (t) { cstream.addTrack(t); });
      var rec = new MediaRecorder(cstream, { mimeType: 'video/mp4', videoBitsPerSecond: 1500000 });
      var chunks = [];
      rec.ondataavailable = function (ev) { if (ev.data && ev.data.size) chunks.push(ev.data); };
      v.muted = false;
      v.loop = false;
      v.playsInline = true;
      function draw() {
        if (v.ended || v.paused) return;
        ctx.drawImage(v, 0, 0, nw, nh);
        requestAnimationFrame(draw);
      }
      rec.start();
      try { await v.play(); } catch (e) {
        try { rec.stop(); } catch (e2) {}
        URL.revokeObjectURL(r.url);
        return file;
      }
      draw();
      await new Promise(function (res) {
        v.addEventListener('ended', res, { once: true });
        setTimeout(res, 12000); // 兜底：最多等 12 秒
      });
      try { rec.stop(); } catch (e) {}
      var blob = await new Promise(function (res) {
        rec.onstop = function () { res(new Blob(chunks, { type: 'video/mp4' })); };
      });
      URL.revokeObjectURL(r.url);
      if (blob.size > 0) return new File([blob], 'compressed.mp4', { type: 'video/mp4' });
      return file;
    } catch (e) { return file; }
  }
  window.compressMedia = async function (file, type) {
    if (type === 'image') return await compressImage(file);
    return await compressVideo(file);
  };
})();
