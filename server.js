const dns = require('dns');
if (dns.setDefaultResultOrder) {
    dns.setDefaultResultOrder('ipv4first');
}

const express = require('express');
const multer = require('multer');
const cors = require('cors');
const fs = require('fs');
const https = require('https');
const { GoogleGenerativeAI } = require('@google/generative-ai');
const { GoogleAIFileManager } = require('@google/generative-ai/server');

const app = express();
app.use(cors());
app.use(express.static('public'));
app.use(express.json());

if (!fs.existsSync('uploads')) { 
    fs.mkdirSync('uploads'); 
}

const upload = multer({ dest: 'uploads/', limits: { fileSize: 30 * 1024 * 1024, files: 1 } });

// আপনার টেস্টে ১০০% পাস করা মডেলগুলো (সবচেয়ে ফাস্ট ও বেশি কোটার মডেল সবার আগে)
const WORKING_GEMINI_MODELS = [
    'gemini-flash-lite-latest',
    'gemini-2.5-flash',
    'gemini-3.5-flash-lite',
    'gemini-3-flash-preview',
    'gemini-3.5-flash',
    'gemini-3.6-flash',
    'gemini-robotics-er-2-preview'
];

const WORKING_MISTRAL_MODELS = [
    'pixtral-12b-2409',
    'pixtral-12b',
    'pixtral-large-latest'
];

let activeKeyPointer = { gemini: 0, mistral: 0 };

// যেসব Key-এর কোটা 0 (Dead) হয়ে গেছে সেগুলো মনে রাখবে যাতে বারবার ট্রাই না করে
const deadZeroQuotaKeys = new Set();

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

function fileToGenerativePart(filePath, ext) {
    if (ext === 'eps' || ext === 'ai') {
        try {
            const content = fs.readFileSync(filePath, 'utf8');
            const match = content.match(/<xapGImg:image>(.*?)<\/xapGImg:image>/s) || 
                          content.match(/<xmpGImg:image>(.*?)<\/xmpGImg:image>/s);
            if (match && match[1]) {
                return {
                    inlineData: {
                        data: match[1].replace(/&#xA;/g, '').replace(/\s/g, ''),
                        mimeType: 'image/jpeg'
                    }
                };
            }
        } catch (e) {}
        return {
            inlineData: {
                data: Buffer.from(fs.readFileSync(filePath)).toString("base64"),
                mimeType: 'application/pdf'
            }
        };
    }

    let mimeType = 'image/jpeg';
    if (ext === 'png') mimeType = 'image/png';
    else if (ext === 'webp') mimeType = 'image/webp';
    else if (ext === 'svg') mimeType = 'image/svg+xml';
    else if (ext === 'pdf') mimeType = 'application/pdf';

    return {
        inlineData: {
            data: Buffer.from(fs.readFileSync(filePath)).toString("base64"),
            mimeType
        }
    };
}

function parseAiOutput(responseText) {
    if (!responseText) throw new Error("Empty response from AI");
    let text = responseText.trim();

    if (text.startsWith("```json")) {
        text = text.replace(/```json\n?/i, '').replace(/```$/, '').trim();
    } else if (text.startsWith("```")) {
        text = text.replace(/```\n?/, '').replace(/```$/, '').trim();
    } else {
        const match = text.match(/\{[\s\S]*\}/);
        if (match) text = match[0];
    }

    const parsed = JSON.parse(text);
    const rawTags = parsed.tags || parsed.keywords || [];
    const finalTags = typeof rawTags === 'string' 
        ? rawTags.split(',').map(t => t.trim()).filter(Boolean) 
        : rawTags;

    if (!parsed.title) throw new Error("Invalid JSON: Missing title");

    return {
        title: parsed.title,
        description: parsed.description || '',
        tags: finalTags
    };
}

function parsePromptOutput(responseText) {
    if (!responseText) throw new Error("Empty response from AI");
    const match = responseText.match(/\{[\s\S]*\}/);
    const parsed = JSON.parse(match ? match[0] : responseText);
    if (typeof parsed.prompt !== 'string' || !parsed.prompt.trim()) throw new Error("Invalid JSON: Missing prompt");
    return { prompt: keepYears(parsed.prompt.trim(), parsed.years) };
}

// AI ভুল করে year বদলে বা বাদ দিলে ঠিক করে দেয়
function keepYears(prompt, years) {
    const wanted = [...new Set((Array.isArray(years) ? years : []).map(String).filter(y => /^(19|20)\d{2}$/.test(y)))];
    if (!wanted.length) return prompt;

    let result = prompt;
    if (wanted.length === 1) {
        result = result.replace(/\b20[2-4]\d\b/g, wanted[0]);
    }
    const missing = wanted.filter(y => !result.includes(y));
    if (!missing.length) return result;

    const note = `Show the year ${missing.map(y => `"${y}"`).join(' and ')} clearly with exactly these digits.`;
    const [body, ...params] = result.split(/(?= --)/); // Midjourney-র --ar শেষেই থাকবে
    return `${body} ${note}${params.join('')}`;
}

function httpsPostJson(urlString, headers, bodyObj) {
    return new Promise((resolve, reject) => {
        const url = new URL(urlString);
        const payload = JSON.stringify(bodyObj);
        const options = {
            hostname: url.hostname,
            path: url.pathname + url.search,
            method: 'POST',
            family: 4,
            headers: {
                'Content-Type': 'application/json',
                'Content-Length': Buffer.byteLength(payload),
                ...headers
            },
            timeout: 60000
        };
        const req = https.request(options, (res) => {
            let rawData = '';
            res.on('data', (chunk) => { rawData += chunk; });
            res.on('end', () => {
                let parsedData = {};
                try { parsedData = JSON.parse(rawData); } catch (e) { parsedData = { raw: rawData }; }
                resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode, data: parsedData });
            });
        });
        req.on('error', (err) => reject(err));
        req.on('timeout', () => { req.destroy(); reject(new Error('Request Timeout')); });
        req.write(payload);
        req.end();
    });
}

function getModelsList(baseModels, selectedModel) {
    if (selectedModel && selectedModel !== 'auto') {
        const others = baseModels.filter(m => m !== selectedModel);
        return [selectedModel, ...others];
    }
    return [...baseModels];
}

// ===== API সমস্যা সহজ ভাষায় বোঝানো (উপরেরটা বেশি গুরুত্বপূর্ণ) =====
const API_PROBLEMS = [
    ['INVALID_KEY', /api_key_invalid|api key not valid|api key expired|unauthorized|\b401\b/i, 'API Key ভুল বা বাতিল', 'নতুন Key কপি করে আবার বসান।'],
    ['NO_QUOTA', /"quota_limit_value":"0"|limit: 0\b|free tier is not available|permission_denied|\b403\b/i, 'এই Key-এর কোনো quota বা অনুমতি নেই', 'অন্য account বা project থেকে নতুন Key নিন।'],
    ['DAILY_LIMIT', /perday|per day|daily/i, 'আজকের limit শেষ', 'অন্য Key যোগ করুন, অথবা কাল আবার চেষ্টা করুন।'],
    ['RATE_LIMIT', /\b429\b|quota|rate.?limit|exhausted|too many requests/i, 'অল্প সময়ে বেশি request (limit শেষ)', '১-২ মিনিট অপেক্ষা করুন, একবারে কম ফাইল দিন বা আরও Key যোগ করুন।'],
    ['NETWORK', /fetch failed|enotfound|econnreset|econnrefused|etimedout|eai_again|timeout|network/i, 'Internet সংযোগে সমস্যা', 'Internet (দরকার হলে VPN) চেক করে আবার চেষ্টা করুন।'],
    ['OVERLOADED', /\b50[0234]\b|overloaded|unavailable|high demand/i, 'AI server এখন ব্যস্ত', 'কিছুক্ষণ পর আবার চেষ্টা করুন।'],
    ['BLOCKED', /safety|blocked|prohibited|recitation/i, 'AI এই ছবিটা প্রসেস করতে রাজি হয়নি', 'অন্য ছবি দিয়ে চেষ্টা করুন।'],
    ['BAD_FILE', /mime|unsupported|unable to process|invalid_argument|video processing failed/i, 'ফাইলটা পড়া যায়নি', 'JPG বা PNG করে আবার দিন।'],
    ['BAD_MODEL', /\b404\b|not found|is not supported/i, 'এই Model পাওয়া যায়নি', 'Model হিসেবে Auto বেছে নিন।'],
    ['BAD_REPLY', /json|empty response|missing/i, 'AI ঠিকমতো উত্তর দেয়নি', 'আবার চেষ্টা করুন।']
];

function describeProblem(message) {
    const index = API_PROBLEMS.findIndex(p => p[1].test(message || ''));
    if (index === -1) return { rank: API_PROBLEMS.length, code: 'UNKNOWN', title: 'অজানা সমস্যা', help: String(message || '').slice(0, 200) };
    const [code, , title, help] = API_PROBLEMS[index];
    return { rank: index, code, title, help };
}

// প্রতি Key-এর সবচেয়ে গুরুত্বপূর্ণ সমস্যাটা মনে রাখে
function noteProblem(issues, keyNumber, keyHint, message) {
    const found = describeProblem(message);
    const old = issues.get(keyNumber);
    if (!old || found.rank < old.rank) issues.set(keyNumber, { ...found, keyNumber, keyHint });
}

function httpsGetJson(urlString, headers) {
    return new Promise((resolve, reject) => {
        const req = https.get(urlString, { headers, family: 4, timeout: 20000 }, (res) => {
            let raw = '';
            res.on('data', (chunk) => { raw += chunk; });
            res.on('end', () => resolve({ status: res.statusCode, raw }));
        });
        req.on('error', reject);
        req.on('timeout', () => req.destroy(new Error('Request Timeout')));
    });
}

app.post('/api/check-keys', async (req, res) => {
    const { aiProvider, apiKeys } = req.body || {};
    const keys = String(apiKeys || '').split(',').map(k => k.replace(/['"\s]+/g, '')).filter(Boolean);
    const results = await Promise.all(keys.map(async (key, i) => {
        const base = { keyNumber: i + 1, keyHint: `..${key.slice(-4)}` };
        try {
            const r = aiProvider === 'mistral'
                ? await httpsGetJson('https://api.mistral.ai/v1/models', { Authorization: `Bearer ${key}` })
                : await httpsGetJson('https://generativelanguage.googleapis.com/v1beta/models', { 'x-goog-api-key': key });
            if (r.status === 200) return { ...base, ok: true };
            return { ...base, ok: false, ...describeProblem(`${r.status} ${r.raw}`) };
        } catch (err) {
            return { ...base, ok: false, ...describeProblem(`network ${err.message}`) };
        }
    }));
    res.json({ results });
});

app.post('/api/generate-seo', upload.single('image'), async (req, res) => {
    let fileToProcess = req.file?.path;

    try {
        const { aiProvider = 'gemini', apiKeys, imageType, aiModel, titleWords = 10, descWords = 30, tagCount = 25, customPrompt, mode, promptLength, promptStyle, matchLevel } = req.body;
        const isPromptMode = mode === 'prompt';
        const parseOutput = isPromptMode ? parsePromptOutput : parseAiOutput;

        // শুধুমাত্র ওয়েবসাইটের বক্সে দেওয়া Key-গুলো নেওয়া হবে (.env এর পুরনো নষ্ট Key নেওয়া হবে না)
        let keysArray = (apiKeys || '').split(',').map(k => k.replace(/['"\s]+/g, '').trim()).filter(k => k);

        if (keysArray.length === 0) {
            return res.status(400).json({ error: "No valid API Key found. Please paste your working API Key in the sidebar." });
        }

        const originalName = req.body.originalName || (req.file ? req.file.originalname : "Stock Asset");
        const ext = req.file ? req.file.originalname.split('.').pop().toLowerCase() : 'jpg';
        const isVideo = ['mp4', 'mov', 'avi', 'webm', 'mkv'].includes(ext);

        if (aiProvider === 'mistral' && isVideo) {
            return res.status(400).json({ error: "Mistral AI does not support Video files! Switch to Gemini." });
        }

        let customPromptText = (customPrompt && customPrompt !== 'undefined' && customPrompt !== 'null') ? customPrompt.trim() : '';

        let prompt = `Act as an expert microstock contributor and SEO specialist. Analyze the image and generate highly commercial metadata for Adobe Stock and Shutterstock.
Asset Type: ${imageType || 'Photography'}
Original Filename: ${originalName}

Output STRICTLY in valid JSON format with exactly these three keys:
- "title": A clear, descriptive, high buyer-intent commercial title (around ${titleWords} words). Front-load primary keywords. Never start with "A photo of" or "An illustration of".
- "description": A commercial keyword-rich description (around ${descWords} words).
- "tags": An array of exactly ${tagCount} highly relevant lowercase keywords ordered by relevance.
${customPromptText ? `\nMANDATORY CUSTOM USER INSTRUCTION (MUST OBEY STRICTLY): "${customPromptText}"\n` : ''}
Do not add any markdown, explanation, or extra text. Only return the raw JSON object.`;

        // "Generate Prompt" বাটনের জন্য আলাদা নির্দেশনা
        if (isPromptMode) {
            const wordRange = { short: '30 to 50', medium: '60 to 120', long: '150 to 220' }[promptLength] || '60 to 120';
            const styleRule = {
                photo: 'Write it for a photorealistic photograph, with camera, lens and lighting details.',
                vector: 'Write it for a clean flat vector illustration.',
                render: 'Write it for a high quality 3D render, with materials and lighting details.',
                midjourney: 'Write it as a Midjourney prompt: comma separated descriptive phrases, ending with a suitable --ar aspect ratio.'
            }[promptStyle] || 'Keep the same art style or medium as the original.';
            // অরিজিনালের সাথে কতটুকু মিল থাকবে (user ঠিক করে, default 40%)
            const match = Math.min(90, Math.max(10, parseInt(matchLevel, 10) || 40));
            const changeRule = match <= 25
                ? 'Keep only the broad commercial theme. Invent a new main subject design, setting, composition, camera angle, color palette and lighting.'
                : match <= 50
                ? 'Keep the general topic and art medium, but make it clearly a different picture: change the composition and camera angle, the background and setting, the color palette and lighting, and the pose, action or appearance of the subject.'
                : match <= 75
                ? 'Keep the main subject and concept, but change the background, camera angle, lighting and color accents.'
                : 'Stay close to the original concept and make only small variations in angle, lighting and details.';

            // একই ধরনের অনেক ছবি দিলেও যাতে প্রতিটার প্রম্পট আলাদা হয়
            const directions = ['a different time of day', 'a fresh color story', 'a new camera viewpoint', 'a different environment', 'a new action or gesture', 'a different arrangement with generous copy space', 'a different season or weather', 'a different lens and depth of field'];
            const twist = match <= 75
                ? `For this version, explore ${directions.sort(() => Math.random() - 0.5).slice(0, 2).join(' and ')}, where it suits the subject.`
                : '';

            prompt = `Act as an expert AI image prompt engineer for microstock. Study the ${isVideo ? 'video' : 'image'} only as a reference and write one English prompt for a NEW, original and more commercially valuable ${isVideo ? 'video' : 'image'}.
Similarity target: about ${match}% like the reference and at least ${100 - match}% different.
${changeRule}
${twist}
Never recreate the reference composition exactly.
Make it better than the reference: clear focal point, clean uncluttered composition, flattering light, rich but natural color, sharp detail, useful copy space and a concept that buyers search for.
Cover: main subject, action, background, composition, camera angle and lens, lighting, color palette, art style or medium, and mood.
Write it as a single paragraph of ${wordRange} words. ${styleRule} Describe only the new picture and never mention the reference. No brand names, logos, trademarks, text (except the year rule below), watermarks, artist names, fictional characters or real people's names.
YEAR RULE (overrides every other rule above): if the reference shows a year, such as on a New Year design, the new picture must show exactly the same year digits, written in double quotes in the prompt, as a clear element. Never change, increase, decrease or remove the year. Change only the design around it.
Output STRICTLY in valid JSON format with exactly two keys: "prompt", and "years" (an array of the years visible in the reference, or [] if there are none). No markdown or extra text.`;
        }

        if (req.body.videoFrames === '1') {
            prompt += `\nNOTE: This image is a strip of 3 frames (start, middle, end) taken from ONE video clip. Treat it as a single video and describe the video as a whole, not as a collage or a series of photos.`;
        }

        let imagePart = null;
        if (!isVideo && fileToProcess && fs.existsSync(fileToProcess)) {
            imagePart = fileToGenerativePart(fileToProcess, ext);
        }

        // ছবি পড়া না গেলে ফাইলের নাম দেখে আন্দাজে প্রম্পট বানাবে না
        const canSeeImage = imagePart && (aiProvider !== 'mistral' || imagePart.inlineData.mimeType.startsWith('image/'));
        if (isPromptMode && !isVideo && !canSeeImage) {
            return res.status(400).json({ error: "This file has no readable preview, so a prompt cannot be generated." });
        }

        let seoResult = null;
        let lastErrorMessage = null;
        let isLimitReached = false;
        let allKeysAreDeadZeroQuota = true;
        let usedKeyNumber = null;
        let usedKeyHint = null;
        let usedModel = null;
        const keyIssues = new Map();

        const keyStartIdx = (activeKeyPointer[aiProvider]++) % keysArray.length;

        // ====================================================
        // ⚡ GOOGLE GEMINI (হুবহু আপনার টেস্ট স্ক্রিপ্টের মেথড)
        // ====================================================
        if (aiProvider !== 'mistral') {
            const modelsToTry = getModelsList(WORKING_GEMINI_MODELS, aiModel);

            for (let offset = 0; offset < keysArray.length; offset++) {
                const keyIndex = (keyStartIdx + offset) % keysArray.length;
                const key = keysArray[keyIndex];
                const keyShort = `..${key.slice(-4)}`;

                const genAI = new GoogleGenerativeAI(key);
                let keySuccess = false;

                for (let mIdx = 0; mIdx < modelsToTry.length; mIdx++) {
                    const modelName = modelsToTry[mIdx];

                    try {
                        console.log(`⏳ Trying Gemini Key #${keyIndex + 1} (${keyShort}) with model [ ${modelName} ]...`);
                        const model = genAI.getGenerativeModel({ model: modelName });
                        let responseText = '';

                        if (isVideo && fileToProcess) {
                            const fileManager = new GoogleAIFileManager(key);
                            const uploadResult = await fileManager.uploadFile(fileToProcess, {
                                mimeType: req.file?.mimetype || 'video/mp4',
                                displayName: originalName,
                            });

                            let fileState = await fileManager.getFile(uploadResult.file.name);
                            while (fileState.state === "PROCESSING") {
                                await sleep(3000);
                                fileState = await fileManager.getFile(uploadResult.file.name);
                            }
                            if (fileState.state === "FAILED") throw new Error("Video processing failed.");

                            const result = await model.generateContent([
                                prompt,
                                { fileData: { fileUri: uploadResult.file.uri, mimeType: uploadResult.file.mimeType } }
                            ]);
                            responseText = result.response.text();
                            try { await fileManager.deleteFile(uploadResult.file.name); } catch(e){}
                        } else if (imagePart) {
                            const result = await model.generateContent([prompt, imagePart]);
                            responseText = result.response.text();
                        } else {
                            const result = await model.generateContent([prompt + `\n(Analyze based on filename: ${originalName})`]);
                            responseText = result.response.text();
                        }

                        seoResult = parseOutput(responseText);
                        usedKeyNumber = keyIndex + 1;
                        usedKeyHint = keyShort;
                        usedModel = modelName;
                        allKeysAreDeadZeroQuota = false;
                        console.log(`🎉 Success! Generated using Key #${usedKeyNumber} (${keyShort}) [ ${modelName} ] for: ${originalName}`);
                        keySuccess = true;
                        break;
                    } catch (err) {
                        const fullErr = err.message || '';
                        const shortError = fullErr.split('\n')[0];
                        lastErrorMessage = shortError;
                        const errLower = fullErr.toLowerCase();
                        noteProblem(keyIssues, keyIndex + 1, keyShort, fullErr);

                        // ১. যদি প্রজেক্টে quota_limit_value: "0" বা Free tier not available থাকে -> এই Key নষ্ট, সাথে সাথে পরের Key-তে যাবে!
                        if (
                            fullErr.includes('"quota_limit_value":"0"') || 
                            errLower.includes('free tier is not available') || 
                            fullErr.includes('403') || 
                            fullErr.includes('401') || 
                            errLower.includes('api_key_invalid')
                        ) {
                            console.log(`🚫 Key #${keyIndex + 1} (${keyShort}) has ZERO quota (Project disabled by Google). Skipping this Key immediately!`);
                            deadZeroQuotaKeys.add(key);
                            lastErrorMessage = `Key #${keyIndex + 1} (${keyShort}) has 0 Quota Limit on Google Cloud. Please replace it with a working API Key.`;
                            break; // এই Key-এর বাকি মডেল ট্রাই না করে সরাসরি পরের Key-তে যাবে!
                        }

                        allKeysAreDeadZeroQuota = false;
                        console.log(`⚠️ Failed on Key #${keyIndex + 1} (${keyShort}) [ ${modelName} ] -> ${shortError}`);

                        // ২. যদি সাধারণ Rate Limit (429) হয়, তবে ১.২ সেকেন্ড অপেক্ষা করে পরের মডেল ট্রাই করবে
                        if (fullErr.includes('429') || errLower.includes('quota') || errLower.includes('rate_limit') || errLower.includes('exhausted')) {
                            isLimitReached = true;
                            await sleep(1200);
                            continue;
                        } else {
                            continue;
                        }
                    }
                }
                if (keySuccess) break;
            }
        }
        // ====================================================
        // 🤖 MISTRAL AI LOGIC
        // ====================================================
        else {
            allKeysAreDeadZeroQuota = false;
            const mistralModels = getModelsList(WORKING_MISTRAL_MODELS, aiModel);

            for (let offset = 0; offset < keysArray.length; offset++) {
                const keyIndex = (keyStartIdx + offset) % keysArray.length;
                const key = keysArray[keyIndex];
                const keyShort = `..${key.slice(-4)}`;
                let keySuccess = false;

                for (let modelName of mistralModels) {
                    try {
                        let contentArray = [{ type: "text", text: prompt }];
                        if (imagePart && imagePart.inlineData.mimeType.startsWith('image/')) {
                            contentArray.push({
                                type: "image_url",
                                image_url: `data:${imagePart.inlineData.mimeType};base64,${imagePart.inlineData.data}`
                            });
                        }

                        const response = await httpsPostJson(
                            'https://api.mistral.ai/v1/chat/completions',
                            { 'Authorization': `Bearer ${key}` },
                            {
                                model: modelName,
                                messages: [{ role: "user", content: contentArray }],
                                response_format: { type: "json_object" }
                            }
                        );

                        if (!response.ok) {
                            throw new Error(`${response.status}: ${response.data?.message || JSON.stringify(response.data)}`);
                        }

                        const responseText = response.data?.choices?.[0]?.message?.content;
                        seoResult = parseOutput(responseText);

                        usedKeyNumber = keyIndex + 1;
                        usedKeyHint = keyShort;
                        usedModel = modelName;
                        console.log(`🎉 Success with Mistral Key #${usedKeyNumber} (${keyShort}) [ ${modelName} ]`);
                        keySuccess = true;
                        break;
                    } catch (err) {
                        lastErrorMessage = err.message;
                        noteProblem(keyIssues, keyIndex + 1, keyShort, err.message);
                        if (err.message.includes('429') || err.message.toLowerCase().includes('rate')) {
                            isLimitReached = true;
                            await sleep(1200);
                            continue;
                        } else if (err.message.includes('401')) {
                            break;
                        }
                    }
                }
                if (keySuccess) break;
            }
        }

        if (seoResult) {
            res.json({
                ...seoResult,
                usedKeyNumber,
                usedKeyHint,
                usedModel,
                keyIssues: [...keyIssues.values()].filter(k => k.keyNumber !== usedKeyNumber)
            });
        } else {
            // যদি সব Key-ই 0 Quota (Dead) হয়, তবে ৪২৯ না দিয়ে ৪০০ দেবে যাতে ইউজার বুঝে Key পাল্টাতে হবে
            const statusCode = (isLimitReached && !allKeysAreDeadZeroQuota) ? 429 : 500;
            const issues = [...keyIssues.values()];
            const main = [...issues].sort((a, b) => b.rank - a.rank)[0] || describeProblem(lastErrorMessage);
            res.status(statusCode).json({
                error: main.title,
                details: `${main.title}। ${main.help}`,
                keyIssues: issues,
                technical: lastErrorMessage,
                fatal: issues.length > 0 && issues.every(k => k.code === 'INVALID_KEY' || k.code === 'NO_QUOTA')
            });
        }

    } catch (error) {
        res.status(500).json({ error: error.message });
    } finally {
        if (fileToProcess && fs.existsSync(fileToProcess)) {
            try { fs.unlinkSync(fileToProcess); } catch(e) {}
        }
    }
});

// ফাইল বেশি বড় হলে পরিষ্কার বার্তা
app.use((err, req, res, next) => {
    if (err && err.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: 'ফাইল বড় (৩০MB-এর বেশি)', details: 'ফাইলটা ছোট করে দিন।' });
    res.status(500).json({ error: err ? err.message : 'Server error' });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`🚀 Server running on port ${PORT}`));