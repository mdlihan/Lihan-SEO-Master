// ===== ফাইল প্রস্তুত করা (phone-এর memory বাঁচিয়ে) =====
// বড় ছবি/ভিডিও পুরো memory-তে না নিয়ে ছোট preview বানানো হয়; অরিজিনাল ফাইল ডিভাইসেই থাকে।
(() => {
    const VIDEO = ['mp4', 'mov', 'avi', 'webm', 'mkv'];
    const MAX_SIDE = 800;
    let chain = Promise.resolve(); // একসাথে একটাই ভারী কাজ, নাহলে phone crash করে

    const ext = (name) => name.split('.').pop().toLowerCase();

    function loadImage(file) {
        return new Promise((resolve, reject) => {
            const url = URL.createObjectURL(file);
            const img = new Image();
            img.decoding = 'async';
            img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
            img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('decode')); };
            img.src = url;
        });
    }

    async function decodeSmall(file) {
        if (window.createImageBitmap) {
            try { return await createImageBitmap(file, { resizeWidth: 1000, resizeQuality: 'medium' }); } catch (e) {}
        }
        return loadImage(file);
    }

    function toJpeg(canvas) {
        return new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.65));
    }

    async function compressRaster(file) {
        let source;
        try { source = await decodeSmall(file); } catch (e) { return file; }
        let width = source.width, height = source.height;
        if (width > height && width > MAX_SIDE) { height = Math.round(height * MAX_SIDE / width); width = MAX_SIDE; }
        else if (height > MAX_SIDE) { width = Math.round(width * MAX_SIDE / height); height = MAX_SIDE; }
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, width, height);
        ctx.drawImage(source, 0, 0, width, height);
        if (source.close) source.close();
        const blob = await toJpeg(canvas);
        canvas.width = canvas.height = 0;
        return blob ? new File([blob], file.name + '.jpg', { type: 'image/jpeg' }) : file;
    }

    // EPS / AI ফাইলের ভেতরের preview বের করা
    async function vectorPreview(file) {
        try {
            const content = await file.slice(0, 5 * 1024 * 1024).text();
            const match = content.match(/<xapGImg:image>(.*?)<\/xapGImg:image>/s) || content.match(/<xmpGImg:image>(.*?)<\/xmpGImg:image>/s);
            if (!match || !match[1]) return file;
            const bytes = Uint8Array.from(atob(match[1].replace(/&#xA;/g, '').replace(/\s/g, '')), c => c.charCodeAt(0));
            return new File([bytes], file.name + '.jpg', { type: 'image/jpeg' });
        } catch (e) { return file; }
    }

    function seek(video, time) {
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('seek')), 8000);
            video.onseeked = () => { clearTimeout(timer); resolve(); };
            video.currentTime = time;
        });
    }

    // ভিডিওর GB-খানেক ফাইল upload না করে ৩টা frame-এর একটা ছোট ছবি পাঠানো হয়
    function videoFrames(file) {
        return new Promise((resolve, reject) => {
            const url = URL.createObjectURL(file);
            const video = document.createElement('video');
            video.muted = true;
            video.playsInline = true;
            video.preload = 'auto';
            const finish = (fn, value) => {
                clearTimeout(timer);
                video.removeAttribute('src');
                video.load();
                URL.revokeObjectURL(url);
                fn(value);
            };
            const timer = setTimeout(() => finish(reject, new Error('timeout')), 30000);
            video.onerror = () => finish(reject, new Error('video'));
            video.onloadedmetadata = async () => {
                try {
                    if (!video.videoWidth) throw new Error('no video track');
                    const duration = isFinite(video.duration) && video.duration > 0 ? video.duration : 1;
                    const w = 480, h = Math.round(w * video.videoHeight / video.videoWidth);
                    const canvas = document.createElement('canvas');
                    canvas.width = w * 3;
                    canvas.height = h;
                    const ctx = canvas.getContext('2d');
                    for (const [i, at] of [0.15, 0.5, 0.85].entries()) {
                        await seek(video, duration * at);
                        ctx.drawImage(video, i * w, 0, w, h);
                    }
                    const blob = await toJpeg(canvas);
                    canvas.width = canvas.height = 0;
                    if (!blob) throw new Error('blob');
                    const result = new File([blob], file.name + '.jpg', { type: 'image/jpeg' });
                    result.videoFrames = true;
                    finish(resolve, result);
                } catch (e) { finish(reject, e); }
            };
            video.src = url;
        });
    }

    async function prepare(file) {
        const type = ext(file.name);
        if (VIDEO.includes(type)) { try { return await videoFrames(file); } catch (e) { return file; } }
        if (['eps', 'ai'].includes(type)) return vectorPreview(file);
        if (file.size < 150 * 1024 || type === 'svg') return file;
        return compressRaster(file);
    }

    window.compressImage = (file) => {
        const run = chain.then(() => prepare(file));
        chain = run.catch(() => {});
        return run;
    };

    // ফোনের screen বন্ধ হয়ে গেলে কাজ থেমে যায়, তাই কাজ চলার সময় screen জাগিয়ে রাখা
    let lock = null;
    setInterval(async () => {
        if (!navigator.wakeLock) return;
        const stop = document.getElementById('pStopBtn');
        const busy = (typeof isProcessing !== 'undefined' && isProcessing) || (stop && !stop.disabled) || window.__metaBusy;
        try {
            if (busy && !lock) {
                lock = await navigator.wakeLock.request('screen');
                lock.addEventListener('release', () => { lock = null; });
            } else if (!busy && lock) { await lock.release(); lock = null; }
        } catch (e) {}
    }, 2000);
})();
