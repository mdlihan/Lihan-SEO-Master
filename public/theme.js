// ===== Colour control =====
(() => {
    const $ = (id) => document.getElementById(id);
    const STORE = 'lihanTheme';
    const root = document.documentElement;
    const PRESETS = {
        violet: { cMain: '#7c3aed', cSecond: '#ec4899', cSide: '#2e1065', cBg: '#f7f6fd' },
        ocean:  { cMain: '#2563eb', cSecond: '#06b6d4', cSide: '#0c4a6e', cBg: '#f4f8fd' },
        sunset: { cMain: '#ea580c', cSecond: '#e11d48', cSide: '#6b1230', cBg: '#fff7f4' },
        forest: { cMain: '#047857', cSecond: '#0d9488', cSide: '#064e3b', cBg: '#f3faf7' }
    };

    // হালকা রং বাছলে লেখা কালো হবে, গাঢ় রং বাছলে সাদা
    const light = (hex) => {
        const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
        return 0.299 * r + 0.587 * g + 0.114 * b;
    };
    const textOn = (...colors) => colors.reduce((sum, c) => sum + light(c), 0) / colors.length > 160 ? '#17142e' : '#ffffff';

    function apply(colors) {
        const set = (name, value) => root.style.setProperty(name, value);
        set('--a', colors.cMain);
        set('--b', colors.cSecond);
        set('--c', colors.cSecond);
        set('--side', colors.cSide);
        set('--side2', `color-mix(in srgb, ${colors.cSide} 70%, ${textOn(colors.cSide) === '#ffffff' ? '#000' : '#fff'})`);
        // কার্ডের লেখা যাতে পড়া যায়, তাই background সবসময় হালকা থাকবে
        set('--bg', light(colors.cBg) > 190 ? colors.cBg : `color-mix(in srgb, ${colors.cBg} 18%, #fff)`);
        set('--on', textOn(colors.cMain, colors.cSecond));
        set('--on-side', textOn(colors.cSide));
        Object.keys(colors).forEach(id => { $(id).value = colors[id]; });
        document.querySelectorAll('.themes button').forEach(btn => {
            const p = PRESETS[btn.dataset.theme];
            btn.classList.toggle('on', Object.keys(p).every(k => p[k] === colors[k]));
        });
        try { localStorage.setItem(STORE, JSON.stringify(colors)); } catch (e) {}
    }

    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(STORE)); } catch (e) {}
    let current = { ...PRESETS.violet, ...saved };
    apply(current);

    Object.keys(PRESETS.violet).forEach(id => {
        $(id).addEventListener('input', () => { current = { ...current, [id]: $(id).value }; apply(current); });
    });
    document.querySelectorAll('.themes button').forEach(btn => {
        btn.onclick = () => { current = { ...PRESETS[btn.dataset.theme] }; apply(current); };
    });
    $('themeReset').onclick = () => { current = { ...PRESETS.violet }; apply(current); };

    const panel = $('themePanel');
    $('themeToggle').onclick = () => { panel.hidden = !panel.hidden; };
    document.addEventListener('click', (e) => { if (!e.target.closest('.theme-box')) panel.hidden = true; });
})();

// ===== Phone =====
(() => {
    const sidebar = document.querySelector('.sidebar');
    // মেনুর বাইরে চাপ দিলে মেনু বন্ধ হবে
    document.addEventListener('click', (e) => {
        if (!sidebar.classList.contains('mobile-open') || e.target.closest('.sidebar, #mobileMenuBtn, #apiAlert')) return;
        e.preventDefault();
        e.stopPropagation();
        sidebar.classList.remove('mobile-open', 'active', 'show');
    }, true);

    // Phone থেকে http://IP:3000 খুললে browser-এর clipboard থাকে না, তাই বিকল্প
    if (!navigator.clipboard) {
        Object.defineProperty(navigator, 'clipboard', {
            value: {
                writeText(text) {
                    const area = document.createElement('textarea');
                    area.value = text;
                    area.readOnly = true;
                    area.style.cssText = 'position:fixed;top:0;left:0;opacity:0';
                    document.body.appendChild(area);
                    area.select();
                    area.setSelectionRange(0, text.length);
                    document.execCommand('copy');
                    area.remove();
                    return Promise.resolve();
                }
            }
        });
    }
})();
