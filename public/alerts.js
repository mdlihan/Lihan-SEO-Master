// ===== API-তে সমস্যা হলে ব্যবহারকারীকে জানানো =====
(() => {
    const box = document.getElementById('apiAlert');
    const realFetch = window.fetch.bind(window);
    let dismissed = '';   // যে নোটিশ বন্ধ করা হয়েছে সেটা বারবার আসবে না
    let shown = '';

    const make = (tag, text, cls) => {
        const el = document.createElement(tag);
        if (text) el.textContent = text;
        if (cls) el.className = cls;
        return el;
    };

    function show({ type, title, rows = [], note, link }) {
        const id = JSON.stringify([title, rows, note]);
        if (id === dismissed) return;
        shown = id;
        box.className = `api-alert ${type || ''}`;
        box.innerHTML = '';
        const close = make('button', '✖', 'close');
        close.type = 'button';
        close.onclick = () => { box.hidden = true; dismissed = shown; };
        box.append(close, make('h4', title));
        rows.forEach(([head, text]) => {
            const row = make('div', '', 'row');
            row.append(make('b', head), make('span', text));
            box.append(row);
        });
        if (note) box.append(make('p', note));
        if (link) {
            const a = make('a', 'নতুন API Key নিন →');
            a.href = link;
            a.target = '_blank';
            a.rel = 'noopener';
            box.append(a);
        }
        box.hidden = false;
    }

    const keyRow = (k) => [`Key #${k.keyNumber} (${k.keyHint}): ${k.ok ? '✅ ঠিক আছে' : '❌ ' + k.title}`, k.ok ? '' : k.help];
    const keyLink = () => document.getElementById('aiProvider').value === 'mistral'
        ? 'https://console.mistral.ai/api-keys'
        : 'https://aistudio.google.com/apikey';

    // সব Key নষ্ট হলে কাজ pause হবে, যাতে সব ফাইল একে একে fail না করে
    function pauseWork() {
        const seo = document.getElementById('seoPauseBtn');
        if (!seo.disabled && document.getElementById('seoPauseLabel').textContent === 'Pause') seo.click();
        const prompt = document.getElementById('pPauseBtn');
        if (!prompt.disabled) prompt.click();
    }

    function inspect(response, data) {
        const issues = data.keyIssues || [];
        if (response.ok) {
            const bad = issues.filter(k => k.code === 'INVALID_KEY' || k.code === 'NO_QUOTA');
            if (bad.length) show({ type: 'warn', title: '⚠️ কিছু API Key কাজ করছে না', rows: bad.map(keyRow), note: 'অন্য Key দিয়ে কাজ চলছে।', link: keyLink() });
            return;
        }
        if (data.fatal) pauseWork();
        show({
            type: response.status === 429 ? 'warn' : '',
            title: response.status === 429 ? '⏳ API limit শেষ' : `⚠️ ${data.error || 'সমস্যা হয়েছে'}`,
            rows: issues.map(keyRow),
            note: data.fatal ? 'কোনো Key কাজ করছে না, তাই কাজ pause করা হয়েছে। Key ঠিক করে Resume চাপুন।' : issues.length ? '' : data.details,
            link: data.fatal ? keyLink() : ''
        });
    }

    const MAX_UPLOAD = 30 * 1024 * 1024; // server-এর সীমার সাথে মিল
    window.fetch = async (url, options) => {
        if (url !== '/api/generate-seo') return realFetch(url, options);
        const sending = options && options.body && options.body.get && options.body.get('image');
        if (sending && sending.size > MAX_UPLOAD) {
            const message = 'ফাইলটা অনেক বড় এবং ব্রাউজারে ছোট preview বানানো যায়নি। ভিডিও হলে MP4 (H.264) করে দিন।';
            show({ title: '⚠️ ফাইল বড় (৩০MB-এর বেশি)', note: message });
            return new Response(JSON.stringify({ error: 'ফাইল বড় (৩০MB-এর বেশি)', details: message }), { status: 413, headers: { 'Content-Type': 'application/json' } });
        }
        try {
            const response = await realFetch(url, options);
            response.clone().json().then(data => inspect(response, data)).catch(() => {
                show({ title: '⚠️ Server থেকে ভুল উত্তর এসেছে', note: `Status ${response.status}। Terminal-এ error দেখুন।` });
            });
            return response;
        } catch (error) {
            if (error.name !== 'AbortError') show({ title: '🔌 Server-এর সাথে সংযোগ নেই', note: 'Terminal-এ npm start চালু আছে কিনা দেখুন।' });
            throw error;
        }
    };

    document.getElementById('checkKeysBtn').addEventListener('click', async (event) => {
        const button = event.currentTarget;
        const provider = document.getElementById('aiProvider').value;
        const keys = Array.from(document.querySelectorAll('.api-key-input')).map(i => i.value.trim()).filter(Boolean);
        dismissed = '';
        if (!keys.length) return show({ title: '⚠️ কোনো API Key দেওয়া হয়নি', note: 'আগে Key বসান।', link: keyLink() });

        button.disabled = true;
        try {
            const response = await realFetch('/api/check-keys', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ aiProvider: provider, apiKeys: keys.join(',') })
            });
            const { results } = await response.json();
            const rows = Array.from(document.querySelectorAll('.api-key-row')).filter(r => r.querySelector('.api-key-input').value.trim());
            results.forEach((k, i) => rows[i] && rows[i].dispatchEvent(new CustomEvent('keycheck', { detail: { ok: k.ok, text: k.title || 'সমস্যা' } })));
            const allOk = results.every(k => k.ok);
            show({
                type: allOk ? 'ok' : '',
                title: allOk ? '✅ সব Key ঠিক আছে' : '⚠️ Key-তে সমস্যা আছে',
                rows: results.map(keyRow),
                note: 'এই পরীক্ষা শুধু Key সঠিক কিনা দেখে, কত limit বাকি আছে তা বলতে পারে না।',
                link: allOk ? '' : keyLink()
            });
        } catch (error) {
            show({ title: '🔌 Key পরীক্ষা করা যায়নি', note: 'Server চালু আছে কিনা দেখুন।' });
        }
        button.disabled = false;
    });
})();
