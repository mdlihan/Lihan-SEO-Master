// ===== Image to Prompt section =====
(() => {
    const $ = (id) => document.getElementById(id);
    const VIDEO_EXT = ['mp4', 'mov', 'avi', 'webm', 'mkv'];
    let items = [];
    let mode = 'idle'; // idle | running | paused | waiting
    let waitTimer = null;

    const escapeHtml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

    function showTab(isPrompt) {
        $('seoView').hidden = isPrompt;
        $('promptView').hidden = !isPrompt;
        $('metaSettings').hidden = isPrompt;
        $('tabSeo').classList.toggle('active', !isPrompt);
        $('tabPrompt').classList.toggle('active', isPrompt);
    }
    $('tabSeo').onclick = () => showTab(false);
    $('tabPrompt').onclick = () => showTab(true);

    async function requestPrompt(item, signal) {
        saveCurrentInputsToProvider(currentLoadedProvider);
        const provider = $('aiProvider').value;
        const keys = provider === 'mistral' ? settings.mistralKeys : settings.geminiKeys;
        if (!keys || keys.length === 0) return { error: 'প্রথমে Settings-এ API Key দিন।' };

        let model = $('aiModel').value || 'auto';
        if (model === 'custom') model = customModelInput.value.trim() || 'auto';

        const form = new FormData();
        form.append('image', item.file);
        form.append('originalName', item.name);
        form.append('aiProvider', provider);
        form.append('apiKeys', keys.join(','));
        form.append('aiModel', model);
        form.append('mode', 'prompt');
        if (item.file.videoFrames) form.append('videoFrames', '1');
        form.append('promptLength', $('pLength').value);
        form.append('promptStyle', $('pStyle').value);
        form.append('matchLevel', $('pMatch').value);

        try {
            const res = await fetch('/api/generate-seo', { method: 'POST', body: form, signal });
            const data = await res.json();
            if (res.ok && data.prompt) return { prompt: data.prompt };
            if (res.status === 429) return { limit: true };
            return { error: data.details || data.error || 'Failed to generate prompt' };
        } catch (e) {
            return { error: 'Network connection error' };
        }
    }

    const hasKey = () => {
        saveCurrentInputsToProvider(currentLoadedProvider);
        const keys = $('aiProvider').value === 'mistral' ? settings.mistralKeys : settings.geminiKeys;
        return keys && keys.length > 0;
    };
    const count = (status) => items.filter(i => i.status === status).length;

    function setStatus(text) { $('pStatus').textContent = text; }

    function updateBar() {
        const total = items.length, done = count('done'), failed = count('failed');
        const busy = count('processing');
        if (mode === 'running' && !busy && !count('ready')) {
            mode = 'idle';
            setStatus(failed ? `Finished with ${failed} failed.` : total ? 'All prompts generated.' : '');
        }
        $('pTotal').textContent = total;
        $('pDone').textContent = done;
        $('pFailed').textContent = failed;
        $('pWaiting').textContent = count('ready') + busy;
        $('pProgress').style.width = total ? `${Math.round((done + failed) / total * 100)}%` : '0%';
        $('pStartLabel').textContent = mode === 'paused' ? 'Resume' : 'Start';
        $('pStartBtn').disabled = mode === 'running' || mode === 'waiting' || !count('ready');
        $('pPauseBtn').disabled = mode !== 'running' && mode !== 'waiting';
        $('pStopBtn').disabled = mode === 'idle' && !busy;
        $('pRetryBtn').hidden = !failed;
        $('pCopyAllBtn').disabled = $('pDownloadBtn').disabled = !items.some(i => i.prompt);
        $('pClearBtn').disabled = !total;
    }

    function fillCard(card, item) {
        const busy = item.status === 'processing';
        const media = VIDEO_EXT.includes(item.name.split('.').pop().toLowerCase()) && !item.file.videoFrames
            ? `<video src="${item.url}" muted controls playsinline preload="metadata"></video>`
            : `<img src="${item.url}" alt="" loading="lazy" decoding="async">`;
        card.innerHTML = `
            <div class="prompt-media">${media}</div>
            <div class="prompt-body">
                <div class="prompt-name" title="${escapeHtml(item.name)}">${escapeHtml(item.name)}</div>
                ${item.error ? `<div class="prompt-error"><i class="fa-solid fa-triangle-exclamation"></i> ${escapeHtml(item.error)}</div>` : ''}
                ${busy ? '<div class="prompt-loading"><i class="fa-solid fa-spinner fa-spin"></i> Generating prompt...</div>' : ''}
                ${item.status === 'ready' && !item.prompt ? '<div class="prompt-waiting">Ready to generate</div>' : ''}
                ${item.prompt && !busy ? '<textarea class="edit-textarea" rows="7"></textarea>' : ''}
                <div class="prompt-actions">
                    ${item.prompt && !busy ? '<button type="button" class="btn-small primary" data-act="copy"><i class="fa-regular fa-copy"></i> Copy</button>' : ''}
                    ${!busy ? `<button type="button" class="btn-small" data-act="redo"><i class="fa-solid fa-rotate"></i> ${item.prompt ? 'Regenerate' : item.status === 'failed' ? 'Retry' : 'Generate'}</button>` : ''}
                    <button type="button" class="btn-small" data-act="remove"><i class="fa-solid fa-trash"></i> Remove</button>
                </div>
            </div>`;

        const area = card.querySelector('textarea');
        if (area) {
            area.value = item.prompt;
            area.oninput = () => { item.prompt = area.value; };
        }
        card.querySelectorAll('[data-act]').forEach(btn => {
            btn.onclick = () => {
                if (btn.dataset.act === 'copy') copy(item.prompt, btn);
                if (btn.dataset.act === 'redo') generate(item);
                if (btn.dataset.act === 'remove') {
                    item.controller?.abort();
                    items = items.filter(i => i !== item);
                    URL.revokeObjectURL(item.url);
                    card.remove();
                    updateBar();
                }
            };
        });
    }

    function refresh(item) {
        if (items.includes(item)) fillCard(item.card, item);
        updateBar();
    }

    async function generate(item) {
        if (!hasKey()) return alert('প্রথমে Settings-এ API Key দিন।');
        const controller = new AbortController();
        item.controller = controller;
        item.status = 'processing';
        item.error = '';
        refresh(item);

        const result = await requestPrompt(item, controller.signal);
        if (controller.signal.aborted) return; // Stop বা Remove চাপা হয়েছে

        if (result.limit) {
            item.status = 'ready';
            handleLimit();
        } else if (result.error && mode === 'running' && item.tries < Number($('pRetries').value)) {
            item.tries++; // Auto Retry
            item.status = 'ready';
        } else if (result.error) {
            item.status = 'failed';
            item.error = result.error;
        } else {
            item.status = 'done';
            item.prompt = result.prompt;
        }
        refresh(item);
        runQueue();
    }

    function runQueue() {
        while (mode === 'running' && count('processing') < Number($('pParallel').value)) {
            const next = items.find(i => i.status === 'ready');
            if (!next) break;
            generate(next);
        }
        updateBar();
    }

    function handleLimit() {
        if (mode === 'waiting') return; // টাইমার আগে থেকেই চলছে
        if (mode !== 'running' || !$('pAutoResume').checked) {
            if (mode === 'running') mode = 'paused';
            setStatus('API limit শেষ। কিছুক্ষণ পর আবার চালু করুন।');
            return;
        }
        mode = 'waiting';
        let left = Number($('pWait').value);
        const tick = () => {
            if (left <= 0) return start();
            setStatus(`API limit শেষ। ${left--} সেকেন্ড পর নিজে থেকে আবার শুরু হবে...`);
            waitTimer = setTimeout(tick, 1000);
        };
        tick();
    }

    function start() {
        clearTimeout(waitTimer);
        if (!hasKey()) return alert('প্রথমে Settings-এ API Key দিন।');
        mode = 'running';
        setStatus('Generating...');
        runQueue();
    }

    function pause() {
        clearTimeout(waitTimer);
        mode = 'paused';
        setStatus('Paused. চলমান ছবিগুলো শেষ হবে, নতুন কোনোটা শুরু হবে না।');
        updateBar();
    }

    function stop() {
        clearTimeout(waitTimer);
        mode = 'idle';
        items.filter(i => i.status === 'processing').forEach(item => {
            item.controller.abort();
            item.status = item.prompt ? 'done' : 'ready';
            fillCard(item.card, item);
        });
        setStatus('Stopped.');
        updateBar();
    }

    async function addFiles(files) {
        for (const original of files) {
            const file = await compressImage(original);
            const item = { name: original.name, file, url: URL.createObjectURL(file), prompt: '', error: '', status: 'ready', tries: 0 };
            item.card = document.createElement('div');
            item.card.className = 'prompt-card';
            items.push(item);
            $('pList').appendChild(item.card);
            refresh(item);
            if ($('pAutoStart').checked && mode === 'idle' && hasKey()) start();
            else runQueue();
        }
    }

    function copy(text, btn) {
        navigator.clipboard.writeText(text);
        const old = btn.innerHTML;
        btn.innerHTML = '<i class="fa-solid fa-check"></i> Copied';
        setTimeout(() => { btn.innerHTML = old; }, 1500);
    }

    // শুধু প্রম্পট, প্রতিটার পর এক লাইন ফাঁকা (ফাইলের নাম থাকবে না)
    const allPrompts = () => items.filter(i => i.prompt)
        .map(i => i.prompt.replace(/\s*[\r\n]+\s*/g, ' ').trim())
        .join('\r\n\r\n');

    const drop = $('pDropArea'), input = $('pInput');
    drop.onclick = () => input.click();
    input.onclick = (e) => e.stopPropagation();
    input.onchange = () => { addFiles(Array.from(input.files)); input.value = ''; };
    drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('active'); });
    drop.addEventListener('dragleave', () => drop.classList.remove('active'));
    drop.addEventListener('drop', (e) => {
        e.preventDefault();
        drop.classList.remove('active');
        addFiles(Array.from(e.dataTransfer.files));
    });

    $('pStartBtn').onclick = start;
    $('pPauseBtn').onclick = pause;
    $('pStopBtn').onclick = stop;
    $('pRetryBtn').onclick = () => {
        items.filter(i => i.status === 'failed').forEach(i => { i.status = 'ready'; i.error = ''; i.tries = 0; fillCard(i.card, i); });
        start();
    };
    $('pCopyAllBtn').onclick = (e) => copy(allPrompts(), e.currentTarget);
    $('pDownloadBtn').onclick = () => {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(new Blob([allPrompts()], { type: 'text/plain' }));
        a.download = 'image_prompts.txt';
        a.click();
    };
    $('pClearBtn').onclick = () => {
        stop();
        setStatus('');
        items.forEach(i => URL.revokeObjectURL(i.url));
        items = [];
        $('pList').innerHTML = '';
        updateBar();
    };

    // ===== User controls (ব্রাউজারে সেভ থাকে) =====
    const STORE = 'lihanPromptControls';
    const IDS = ['pMatch', 'pParallel', 'pLength', 'pStyle', 'pRetries', 'pWait', 'pAutoStart', 'pAutoResume'];
    const prop = (el) => el.type === 'checkbox' ? 'checked' : 'value';
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem(STORE)) || {}; } catch (e) {}

    const save = () => {
        IDS.forEach(id => { saved[id] = $(id)[prop($(id))]; });
        try { localStorage.setItem(STORE, JSON.stringify(saved)); } catch (e) {}
    };
    const showMatch = () => {
        const match = Number($('pMatch').value);
        $('pMatchVal').textContent = `${match}%`;
        $('pDiffVal').textContent = `${100 - match}%`;
        $('pMatchHint').textContent = match > 50
            ? '⚠️ মিল ৫০%-এর বেশি: Adobe Stock "similar content" বলে reject করতে পারে।'
            : match <= 25 ? 'অনেকটাই নতুন আইডিয়া, শুধু মূল theme থাকবে।' : '✅ একই বিষয়, কিন্তু স্পষ্টভাবে আলাদা ছবি।';
        $('pMatchHint').classList.toggle('risk', match > 50);
    };

    IDS.forEach(id => {
        const el = $(id);
        if (id in saved) el[prop(el)] = saved[id];
        el.addEventListener('input', () => {
            $('pParallelVal').textContent = $('pParallel').value;
            showMatch();
            save();
            runQueue();
        });
    });
    $('pParallelVal').textContent = $('pParallel').value;
    showMatch();

    updateBar();
})();
