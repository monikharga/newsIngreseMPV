import { GoogleGenAI, ThinkingLevel, Type, type GenerateContentResponse } from "@google/genai"
import type { item } from "@/lib/rssparse"

const DEFAULT_MODEL = "gemini-3.6-flash"

export type Summary = {
    title: string,
    content: string
}

// The model answered, but not with something we can publish (blocked, empty,
// or not matching the schema). Retrying the same article won't help much,
// unlike quota, network or server errors.
export class InvalidSummaryError extends Error {
    name = "InvalidSummaryError"
}

const INSTRUCTIONS = `You are a news editor. For the article you are given, write:
1. A new, catchy headline of at most 10 words. Do not reuse or lightly reword the article's own headline.
2. A concise summary of at most 150 words.

Rules:
- Use only information from the article. Do not add facts or opinions.
- Plain text only: no markdown, sections or bullet points.
- Split the summary into short paragraphs if that helps readability.
- Respond with JSON containing "title" and "content".`

const SUMMARY_SCHEMA = {
    type: Type.OBJECT,
    properties: {
        title: { type: Type.STRING, description: "The new headline, at most 10 words" },
        content: { type: Type.STRING, description: "The summary, at most 150 words" }
    },
    required: ["title", "content"],
    propertyOrdering: ["title", "content"]
}

// Summaries need little reasoning. In testing, one article took 80s with the
// model's default thinking and 26s with LOW. Set GEMINI_THINKING_LEVEL=default to
// leave it to the model (needed for models without thinking levels).
function thinkingConfig() {
    const level = (process.env.GEMINI_THINKING_LEVEL || ThinkingLevel.LOW).toUpperCase()
    return (Object.values(ThinkingLevel) as string[]).includes(level)
        ? { thinkingLevel: level as ThinkingLevel }
        : undefined
}

let ai: GoogleGenAI | undefined

// Created on first use so a missing key fails the summarize step with a clear
// message instead of failing every import of this module.
function getAi(): GoogleGenAI {
    if (!ai) {
        const apiKey = process.env.GEMINI_API_KEY || process.env.API_KEY
        if (!apiKey) throw new Error("Set GEMINI_API_KEY (or API_KEY) to call Gemini")
        // Retries 408/429/5xx with backoff; without retryOptions the SDK makes one attempt.
        ai = new GoogleGenAI({ apiKey, httpOptions: { retryOptions: { attempts: 3 } } })
    }
    return ai
}

export async function Summer(article: Pick<item, "title" | "content">, abortSignal?: AbortSignal): Promise<Summary> {
    const res = await getAi().models.generateContent({
        model: process.env.GEMINI_MODEL || DEFAULT_MODEL,
        contents: `Title: ${article.title}\nDescription: ${article.content}`,
        config: {
            systemInstruction: INSTRUCTIONS,
            responseMimeType: "application/json",
            responseSchema: SUMMARY_SCHEMA,
            thinkingConfig: thinkingConfig(),
            abortSignal
        }
    })
    return parseSummary(res)
}

function parseSummary(res: GenerateContentResponse): Summary {
    const text = res.text
    if (!text) {
        const reason = res.promptFeedback?.blockReason ?? res.candidates?.[0]?.finishReason ?? "empty response"
        throw new InvalidSummaryError(`Gemini returned no text (${reason})`)
    }

    let data: unknown
    try {
        // JSON mode shouldn't add code fences, but strip them if it ever does.
        data = JSON.parse(text.replace(/^\s*```(?:json)?\s*|\s*```\s*$/g, ""))
    } catch {
        throw new InvalidSummaryError(`Gemini returned invalid JSON: ${text.slice(0, 120)}`)
    }

    const { title, content } = (typeof data === "object" && data !== null ? data : {}) as Record<string, unknown>
    if (typeof title !== "string" || !title.trim() || typeof content !== "string" || !content.trim()) {
        throw new InvalidSummaryError("Gemini response is missing title or content")
    }
    return { title: title.trim(), content: content.trim() }
}
