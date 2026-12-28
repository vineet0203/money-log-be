const fs = require('fs');
const OpenAI = require('openai');
const sharp = require('sharp');

let openaiClient = null;

/**
 * Returns a shared OpenAI client configured from OPENAI_API_KEY.
 */
function getOpenAIClient() {
  const apiKey = (process.env.OPENAI_API_KEY || '').trim();
  if (!apiKey) {
    const err = new Error('OPENAI_API_KEY is not configured on the backend server.');
    err.statusCode = 503;
    throw err;
  }
  if (!openaiClient) {
    openaiClient = new OpenAI({ apiKey });
  }
  return openaiClient;
}

/**
 * Prepares an in-memory resized WebP image content part for OpenAI Vision
 * without modifying the original lossless file on disk.
 */
async function buildImageContentPart(
  filePath,
  { maxDimension = 2048, quality = 88, detail = 'high' } = {}
) {
  const buffer = await sharp(filePath)
    .rotate()
    .resize({
      width: maxDimension,
      height: maxDimension,
      fit: 'inside',
      withoutEnlargement: true,
    })
    .webp({ quality })
    .toBuffer();

  return {
    type: 'image_url',
    image_url: {
      url: `data:image/webp;base64,${buffer.toString('base64')}`,
      detail,
    },
  };
}

/**
 * Prepares a PDF file content part for OpenAI.
 */
function buildPdfContentPart(filePath, filename = 'document.pdf') {
  const base64 = fs.readFileSync(filePath).toString('base64');
  return {
    type: 'file',
    file: {
      filename,
      file_data: `data:application/pdf;base64,${base64}`,
    },
  };
}

/**
 * Shared OpenAI JSON completion helper reusable across AI features
 * (receipts, categorization, financial insights, etc.).
 */
async function generateJsonCompletion({
  systemPrompt,
  userContent,
  model = process.env.OPENAI_MODEL || process.env.OPENAI_RECEIPT_MODEL || 'gpt-4o-mini',
  temperature = 0.1,
}) {
  const client = getOpenAIClient();

  const response = await client.chat.completions.create({
    model,
    temperature,
    response_format: { type: 'json_object' },
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userContent },
    ],
  });

  const rawText = response.choices?.[0]?.message?.content || '{}';
  try {
    return JSON.parse(rawText);
  } catch {
    return {};
  }
}

module.exports = {
  getOpenAIClient,
  buildImageContentPart,
  buildPdfContentPart,
  generateJsonCompletion,
};
