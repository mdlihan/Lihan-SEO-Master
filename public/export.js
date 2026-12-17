// ===== Metadata সহ ছবি ডাউনলোড =====
(() => {
    const $ = (id) => document.getElementById(id);
    const MB = 1024 * 1024;

    const cleanName = (text) => String(text).replace(/[\u0000-\u001F<>:"/\\|?*]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '').slice(0, 100);
    const split = (name) => { const i = name.lastIndexOf('.'); return i > 0 ? [name.slice(0, i), name.slice(i)] : [name, '']; };

    // preview বানানোর সময় যোগ হওয়া ".jpg" বাদ দিয়ে আসল নাম ফেরত
    function finalName(item, rename, used) {
        const [stem, dot] = split(item.originalName);
        let base = rename && item.seo.title ? cleanName(item.seo.title) || stem : stem;
        let name = base + dot, n = 2;
        while (used.has(name.toLowerCase())) name = `${base}_${n++}${dot}`;
        used.add(name.toLowerCase());
        return name;
    }

    async function run() {
        const done = filesData.filter(f => f.status === 'success' && f.original);
        if (!done.length) return alert('আগে SEO তৈরি করুন, তারপর ডাউনলোড করুন।');

        const partLimit = Number($('metaPartSize').value) * MB || Infinity; // 0 = কোনো সীমা নেই
        const rename = $('metaRename').checked;
        const status = $('metaStatus'), links = $('metaLinks');
        const button = $('metaDownloadBtn');
        button.disabled = true;
        window.__metaBusy = true;
        links.innerHTML = '';

        const used = new Set(), parts = [];
        let current = [], size = 0, embedded = 0, skipped = 0;
        const flush = () => { if (current.length) parts.push(current); current = []; size = 0; };

        for (const [i, item] of done.entries()) {
            status.textContent = `⏳ ফাইল তৈরি হচ্ছে ${i + 1}/${done.length}...`;
            const blob = await LihanMeta.embedMetadata(item.original, item.seo);
            if (blob) embedded++; else skipped++;
            const out = blob || item.original;
            if (current.length && size + out.size > partLimit) flush();
            current.push({ name: finalName(item, rename, used), blob: out });
            size += out.size;
        }
        flush();

        for (const [i, entries] of parts.entries()) {
            status.textContent = `📦 ZIP তৈরি হচ্ছে ${i + 1}/${parts.length}...`;
            const zip = await LihanMeta.makeZip(entries);
            const a = document.createElement('a');
            a.href = URL.createObjectURL(zip);
            a.download = parts.length > 1 ? `Lihan_SEO_part${i + 1}_of_${parts.length}.zip` : 'Lihan_SEO_files.zip';
            a.className = 'meta-link';
            a.textContent = `⬇️ ${a.download} (${entries.length} ফাইল, ${(zip.size / MB).toFixed(0)} MB)`;
            links.appendChild(a);
        }
        status.textContent = `✅ তৈরি। ${embedded}টিতে metadata বসেছে` + (skipped ? `, ${skipped}টি (video/SVG/অন্য ফরম্যাট) যেমন ছিল তেমনই রাখা হয়েছে।` : '।') + ' নিচের বাটনে চাপ দিয়ে ডাউনলোড করুন।';
        window.__metaBusy = false;
        button.disabled = false;
    }

    $('metaDownloadBtn').addEventListener('click', () => run().catch(err => {
        console.error(err);
        window.__metaBusy = false;
        $('metaDownloadBtn').disabled = false;
        $('metaStatus').textContent = '⚠️ ডাউনলোড তৈরি করা যায়নি। ফাইল কম করে (বা Part size ছোট করে) আবার চেষ্টা করুন।';
    }));
})();
