require('dotenv').config();
const express = require('express');
const path = require('path');
const rateLimit = require('express-rate-limit');

const app = express();
app.use(express.json({ limit: '200kb' }));

// Serve the frontend (index.html and any assets) as static files.
// index.html lives in the same folder as this server.js file.
app.use(express.static(__dirname));

// Basic rate limiting so /api/analyze (which costs money per call) can't be hammered.
const analyzeLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 30, // limit each IP to 30 requests per window
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests. Please try again later.' }
});

const API_KEY = process.env.GEMINI_API_KEY;
const MODEL = process.env.GEMINI_MODEL || 'gemini-3.5-flash';

if (!API_KEY) {
  console.warn('\n⚠️  GEMINI_API_KEY is not set. Create server/.env with your key before using /api/analyze.\n');
}

const SYSTEM_PROMPT = `You are a career counselor for Indian students and early professionals. You will receive a JSON profile describing a candidate's education, interests, strengths, work preferences, family background, goals, personality, and skills. Respond with ONLY valid JSON, no markdown fences, no preamble, matching exactly this shape:
{
  "primaryRecommendation": {"title": string, "fitScore": string (e.g. "92% fit"), "why": string (3-4 sentences, specific to this profile, plain language)},
  "alternatives": [{"title": string, "why": string (1-2 sentences)}, {"title": string, "why": string (1-2 sentences)}],
  "roadmap": [{"phase": string (e.g. "Next 3 months"), "title": string, "action": string (1-2 sentences, concrete and specific)}, ... 4 items total, ordered by time],
  "internships": [string, string, string] (specific types of internships or organisations to target),
  "skillsToBuild": [string, string, string, string]
}
Ground every recommendation in the candidate's actual education tier, family constraints, and stated risk tolerance -- do not recommend paths that ignore stated financial or relocation constraints. Be direct and specific, never generic.`;

app.post('/api/analyze', analyzeLimiter, async (req, res) => {
  if (!API_KEY) {
    return res.status(500).json({ error: 'Server is missing GEMINI_API_KEY. Add it to server/.env and restart.' });
  }
  const profile = req.body;
  if (!profile || typeof profile !== 'object') {
    return res.status(400).json({ error: 'Invalid profile payload.' });
  }
  try {
    const geminiUrl = `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent?key=${API_KEY}`;
    const geminiResponse = await fetch(geminiUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        systemInstruction: {
          parts: [{ text: SYSTEM_PROMPT }]
        },
        contents: [
          {
            role: 'user',
            parts: [{ text: JSON.stringify(profile) }]
          }
        ],
        generationConfig: {
          maxOutputTokens: 4000, // Increased token limit to prevent truncation
          responseMimeType: 'application/json',
          responseSchema: {
            type: 'OBJECT',
            properties: {
              primaryRecommendation: {
                type: 'OBJECT',
                properties: {
                  title: { type: 'STRING' },
                  fitScore: { type: 'STRING' },
                  why: { type: 'STRING' }
                },
                required: ['title', 'fitScore', 'why']
              },
              alternatives: {
                type: 'ARRAY',
                items: {
                  type: 'OBJECT',
                  properties: {
                    title: { type: 'STRING' },
                    why: { type: 'STRING' }
                  },
                  required: ['title', 'why']
                }
              },
              roadmap: {
                type: 'ARRAY',
                items: {
                  type: 'OBJECT',
                  properties: {
                    phase: { type: 'STRING' },
                    title: { type: 'STRING' },
                    action: { type: 'STRING' }
                  },
                  required: ['phase', 'title', 'action']
                }
              },
              internships: {
                type: 'ARRAY',
                items: { type: 'STRING' }
              },
              skillsToBuild: {
                type: 'ARRAY',
                items: { type: 'STRING' }
              }
            },
            required: ['primaryRecommendation', 'alternatives', 'roadmap', 'internships', 'skillsToBuild']
          }
        }
      })
    });
    const data = await geminiResponse.json();
    if (!geminiResponse.ok) {
      console.error('Gemini API error:', data);
      return res.status(502).json({ error: data.error?.message || 'Gemini API request failed.' });
    }
    const textBlock = (data.candidates?.[0]?.content?.parts || [])
      .map(p => p.text || '')
      .join('');
    // Clean potential markdown or extra whitespace/newlines
    const clean = textBlock
      .replace(/^```json\s*/i, '')
      .replace(/^```\s*/i, '')
      .replace(/\s*```$/i, '')
      .trim();
    if (!clean) {
      console.error('Empty response from Gemini:', JSON.stringify(data));
      return res.status(502).json({ error: 'Model returned an empty response. Please try again.' });
    }
    let result;
    try {
      result = JSON.parse(clean);
    } catch (parseErr) {
      console.error('Failed to parse model output as JSON. Raw text block:\n', textBlock);
      return res.status(502).json({ error: 'Model returned an unexpected format. Please try again.' });
    }
    res.json(result);
  } catch (err) {
    console.error('Server error calling Gemini API:', err);
    res.status(500).json({ error: 'Unexpected server error. Please try again.' });
  }
});

// Fallback: send index.html for any other route (simple SPA-style serving)
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`\n✅ Apka Career is running: http://localhost:${PORT}\n`);
});