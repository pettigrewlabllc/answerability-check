// The model call for drafted readings, on Gemini. Works in Node and the browser. The key is the
// caller's: GEMINI_API_KEY for the CLI, or one the person pastes into the web app.
import { GoogleGenAI } from '@google/genai';
import type { Complete } from '../core/model-draft.js';

export const DEFAULT_MODEL = 'gemini-2.5-flash';

export function geminiComplete(apiKey: string, model = DEFAULT_MODEL): Complete {
  const ai = new GoogleGenAI({ apiKey });
  return async (prompt, jsonSchema) => {
    const res = await ai.models.generateContent({
      model,
      contents: prompt,
      config: { responseMimeType: 'application/json', responseJsonSchema: jsonSchema, temperature: 0 },
    });
    return res.text ?? '';
  };
}
