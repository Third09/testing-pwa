const GEMINI_ENDPOINT = 'https://generativelanguage.googleapis.com/v1/interactions';
const GEMINI_MODEL = 'gemini-4-hydrogen';

function loadImage(dataUrl) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Could not decode image.'));
    img.src = dataUrl;
  });
}

async function detectFaceCrop(img) {
  // Default center-oval ROI matching the mobile viewfinder guide
  let sx = Math.round(img.width * 0.18);
  let sy = Math.round(img.height * 0.1);
  let sw = Math.round(img.width * 0.64);
  let sh = Math.round(img.height * 0.72);

  if ('FaceDetector' in window) {
    try {
      const detector = new window.FaceDetector({ fastMode: true, maxDetectedFaces: 1 });
      const faces = await detector.detect(img);
      if (faces && faces.length > 0) {
        const box = faces[0].boundingBox;
        const padX = box.width * 0.12;
        const padY = box.height * 0.15;
        sx = Math.max(0, Math.round(box.x - padX));
        sy = Math.max(0, Math.round(box.y - padY));
        sw = Math.min(img.width - sx, Math.round(box.width + padX * 2));
        sh = Math.min(img.height - sy, Math.round(box.height + padY * 2));
        return { sx, sy, sw, sh, faceDetected: true };
      }
    } catch {
      // Fallback silently to center ROI if FaceDetector throws on this platform
    }
  }

  return { sx, sy, sw, sh, faceDetected: false };
}

function l2Normalize(vec) {
  let sumSq = 0;
  for (let i = 0; i < vec.length; i++) sumSq += vec[i] * vec[i];
  const norm = Math.sqrt(sumSq) || 1;
  return vec.map((v) => v / norm);
}

function cosineSimilarity(a, b) {
  if (!a || !b || a.length !== b.length) return 0;
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
  return Math.max(-1, Math.min(1, dot));
}

export async function analyzeImageQuality(dataUrl) {
  const img = await loadImage(dataUrl);
  const size = 96;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, 0, 0, size, size);
  const { data } = ctx.getImageData(0, 0, size, size);

  const gray = new Float32Array(size * size);
  let sum = 0;
  for (let i = 0; i < size * size; i++) {
    const idx = i * 4;
    const lum = 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2];
    gray[i] = lum;
    sum += lum;
  }
  const meanBrightness = sum / (size * size);

  // Laplacian-like sharpness estimate
  let lapSum = 0;
  let lapCount = 0;
  for (let y = 1; y < size - 1; y++) {
    for (let x = 1; x < size - 1; x++) {
      const c = gray[y * size + x];
      const lap =
        4 * c -
        gray[(y - 1) * size + x] -
        gray[(y + 1) * size + x] -
        gray[y * size + (x - 1)] -
        gray[y * size + (x + 1)];
      lapSum += lap * lap;
      lapCount++;
    }
  }
  const sharpness = Math.sqrt(lapSum / lapCount);

  const issues = [];
  if (meanBrightness < 35) issues.push('Image is too dark');
  if (meanBrightness > 230) issues.push('Image is overexposed');
  if (sharpness < 12) issues.push('Image appears blurry');

  return {
    ok: issues.length === 0,
    brightness: Math.round(meanBrightness),
    sharpness: Math.round(sharpness),
    issues
  };
}

export async function extractDescriptor(dataUrl) {
  const img = await loadImage(dataUrl);
  const crop = await detectFaceCrop(img);

  // 1. 16x16 normalized grayscale grid
  const gSize = 16;
  const gCanvas = document.createElement('canvas');
  gCanvas.width = gSize;
  gCanvas.height = gSize;
  const gCtx = gCanvas.getContext('2d');
  gCtx.drawImage(img, crop.sx, crop.sy, crop.sw, crop.sh, 0, 0, gSize, gSize);
  const gData = gCtx.getImageData(0, 0, gSize, gSize).data;

  const rawGray = [];
  let gMean = 0;
  for (let i = 0; i < gSize * gSize; i++) {
    const p = i * 4;
    const lum = 0.299 * gData[p] + 0.587 * gData[p + 1] + 0.114 * gData[p + 2];
    rawGray.push(lum);
    gMean += lum;
  }
  gMean /= rawGray.length;
  const grayGrid = l2Normalize(rawGray.map((v) => v - gMean));

  // 2. 8x8 edge/gradient magnitude grid (lighting-invariant)
  const eSize = 16;
  const gradRaw = [];
  for (let y = 0; y < eSize; y += 2) {
    for (let x = 0; x < eSize; x += 2) {
      let mag = 0;
      for (let dy = 0; dy < 2; dy++) {
        for (let dx = 0; dx < 2; dx++) {
          const cx = x + dx;
          const cy = y + dy;
          const right = cx < eSize - 1 ? rawGray[cy * eSize + cx + 1] : rawGray[cy * eSize + cx];
          const down = cy < eSize - 1 ? rawGray[(cy + 1) * eSize + cx] : rawGray[cy * eSize + cx];
          const center = rawGray[cy * eSize + cx];
          mag += Math.abs(right - center) + Math.abs(down - center);
        }
      }
      gradRaw.push(mag / 4);
    }
  }
  const edgeGrid = l2Normalize(gradRaw);

  // 3. 24-bin RGB color histogram (8 bins per channel)
  const cSize = 32;
  const cCanvas = document.createElement('canvas');
  cCanvas.width = cSize;
  cCanvas.height = cSize;
  const cCtx = cCanvas.getContext('2d');
  cCtx.drawImage(img, crop.sx, crop.sy, crop.sw, crop.sh, 0, 0, cSize, cSize);
  const cData = cCtx.getImageData(0, 0, cSize, cSize).data;
  const hist = new Array(24).fill(0);
  for (let i = 0; i < cSize * cSize; i++) {
    const p = i * 4;
    hist[Math.floor(cData[p] / 32)]++;
    hist[8 + Math.floor(cData[p + 1] / 32)]++;
    hist[16 + Math.floor(cData[p + 2] / 32)]++;
  }
  const colorHist = l2Normalize(hist);

  // 4. 9x8 dHash (64-bit perceptual difference hash)
  const hCanvas = document.createElement('canvas');
  hCanvas.width = 9;
  hCanvas.height = 8;
  const hCtx = hCanvas.getContext('2d');
  hCtx.drawImage(img, crop.sx, crop.sy, crop.sw, crop.sh, 0, 0, 9, 8);
  const hData = hCtx.getImageData(0, 0, 9, 8).data;
  let dHash = '';
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      const idxL = (y * 9 + x) * 4;
      const idxR = (y * 9 + x + 1) * 4;
      const lumL = 0.299 * hData[idxL] + 0.587 * hData[idxL + 1] + 0.114 * hData[idxL + 2];
      const lumR = 0.299 * hData[idxR] + 0.587 * hData[idxR + 1] + 0.114 * hData[idxR + 2];
      dHash += lumL > lumR ? '1' : '0';
    }
  }

  return {
    grayGrid,
    edgeGrid,
    colorHist,
    dHash,
    faceDetected: crop.faceDetected
  };
}

export function compareDescriptors(descA, descB) {
  const graySim = ((cosineSimilarity(descA.grayGrid, descB.grayGrid) + 1) / 2) * 100;
  const edgeSim = Math.max(0, cosineSimilarity(descA.edgeGrid, descB.edgeGrid)) * 100;
  const colorSim = Math.max(0, cosineSimilarity(descA.colorHist, descB.colorHist)) * 100;

  let sameBits = 0;
  const len = Math.min(descA.dHash.length, descB.dHash.length) || 64;
  for (let i = 0; i < len; i++) {
    if (descA.dHash[i] === descB.dHash[i]) sameBits++;
  }
  const hashSim = (sameBits / len) * 100;

  const score = Math.round(
    0.4 * edgeSim + 0.3 * graySim + 0.15 * hashSim + 0.15 * colorSim
  );

  return {
    score: Math.max(0, Math.min(100, score)),
    breakdown: {
      structure: Math.round(edgeSim),
      shading: Math.round(graySim),
      hash: Math.round(hashSim),
      color: Math.round(colorSim)
    }
  };
}

export async function compareWithGemini(refDataUrl, liveDataUrl, personName, apiKey) {
  const refBase64 = refDataUrl.split(',')[1];
  const liveBase64 = liveDataUrl.split(',')[1];

  const prompt = `You are an attendance verification assistant.
Compare Image 1 (reference photo of "${personName}") and Image 2 (live check-in camera capture).
Determine:
1. Whether Image 2 shows the SAME person as Image 1 (account for minor lighting, angle, glasses, or expression differences).
2. Whether Image 2 appears to be a live real person rather than a photo-of-a-screen, blank frame, or obscured face.
3. Give a confidence score from 0 to 100 and a brief 1-sentence reasoning.`;

  const payload = {
    model: GEMINI_MODEL,
    store: false,
    input: [
      { type: 'text', text: prompt },
      { type: 'image', data: refBase64, mime_type: 'image/jpeg' },
      { type: 'image', data: liveBase64, mime_type: 'image/jpeg' }
    ],
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: {
        type: 'object',
        properties: {
          matched: { type: 'boolean' },
          confidence: { type: 'integer' },
          liveness_ok: { type: 'boolean' },
          reasoning: { type: 'string' }
        },
        required: ['matched', 'confidence', 'liveness_ok', 'reasoning']
      }
    }
  };

  const res = await fetch(GEMINI_ENDPOINT, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey
    },
    body: JSON.stringify(payload)
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Gemini API error (${res.status}): ${errText.slice(0, 180)}`);
  }

  const data = await res.json();
  const modelSteps = (data.steps || []).filter((s) => s.type === 'model_output');
  const lastStep = modelSteps[modelSteps.length - 1];
  const textPart = lastStep?.content?.find((c) => c.type === 'text')?.text || '';

  const parsed = JSON.parse(textPart);
  return {
    matched: Boolean(parsed.matched && parsed.liveness_ok),
    score: Math.max(0, Math.min(100, Number(parsed.confidence) || 0)),
    livenessOk: Boolean(parsed.liveness_ok),
    reasoning: parsed.reasoning || 'Verified by Gemini Vision.',
    method: 'gemini'
  };
}

export async function testGeminiConnection(apiKey) {
  const res = await fetch(GEMINI_ENDPOINT, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey
    },
    body: JSON.stringify({
      model: GEMINI_MODEL,
      store: false,
      input: 'Reply with the single word: OK'
    })
  });
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`API ${res.status}: ${errText.slice(0, 140)}`);
  }
  return true;
}

export async function verifyAttendance({ liveDataUrl, person, roster, settings }) {
  const quality = await analyzeImageQuality(liveDataUrl);
  const liveDesc = await extractDescriptor(liveDataUrl);

  let targetPerson = person;
  let bestLocal = null;

  if (targetPerson) {
    const refDesc =
      targetPerson.descriptor || (await extractDescriptor(targetPerson.referencePhoto));
    bestLocal = compareDescriptors(refDesc, liveDesc);
  } else {
    // 1:N Auto-Identify against roster
    for (const candidate of roster) {
      const refDesc =
        candidate.descriptor || (await extractDescriptor(candidate.referencePhoto));
      const cmp = compareDescriptors(refDesc, liveDesc);
      if (!bestLocal || cmp.score > bestLocal.score) {
        bestLocal = cmp;
        targetPerson = candidate;
      }
    }
  }

  if (!targetPerson || !bestLocal) {
    throw new Error('No enrolled people in the roster to compare against.');
  }

  const threshold = Number(settings.threshold ?? 65);
  const canUseGemini =
    settings.aiMode !== 'on-device' &&
    Boolean(settings.geminiApiKey?.trim()) &&
    navigator.onLine;

  if (canUseGemini) {
    try {
      const gem = await compareWithGemini(
        targetPerson.referencePhoto,
        liveDataUrl,
        targetPerson.name,
        settings.geminiApiKey.trim()
      );

      const finalScore =
        settings.aiMode === 'hybrid'
          ? Math.round(gem.score * 0.75 + bestLocal.score * 0.25)
          : gem.score;

      const matched =
        gem.matched &&
        finalScore >= threshold &&
        (!settings.requireLivenessCheck || quality.ok);

      return {
        person: targetPerson,
        matched,
        score: finalScore,
        localScore: bestLocal.score,
        geminiScore: gem.score,
        method: settings.aiMode === 'hybrid' ? 'hybrid' : 'gemini',
        reasoning: gem.reasoning,
        quality
      };
    } catch (err) {
      if (settings.aiMode === 'gemini') {
        throw err;
      }
      // Hybrid mode gracefully falls back to on-device
      const matched =
        bestLocal.score >= threshold && (!settings.requireLivenessCheck || quality.ok);
      return {
        person: targetPerson,
        matched,
        score: bestLocal.score,
        localScore: bestLocal.score,
        geminiScore: null,
        method: 'on-device (fallback)',
        reasoning: `Gemini unavailable (${err.message}). Verified offline via on-device visual match (${bestLocal.score}%).`,
        quality
      };
    }
  }

  const matched =
    bestLocal.score >= threshold && (!settings.requireLivenessCheck || quality.ok);

  const reasoning = quality.ok
    ? `On-device visual match: ${bestLocal.score}% (structure ${bestLocal.breakdown.structure}%, shading ${bestLocal.breakdown.shading}%).`
    : `Quality warning: ${quality.issues.join(', ')}. Visual match: ${bestLocal.score}%.`;

  return {
    person: targetPerson,
    matched,
    score: bestLocal.score,
    localScore: bestLocal.score,
    geminiScore: null,
    method: 'on-device',
    reasoning,
    quality
  };
}
