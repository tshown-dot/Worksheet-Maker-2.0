/**
 * ==============================================================================
 * WORKSHEET MAKER 2.0 - HYBRID CLAUDE VISION AI GRADING ENGINE
 * ==============================================================================
 *
 * Uses Anthropic Claude Haiku 4.5 (`claude-haiku-4-5`, with Sonnet fallback)
 * for fast, cost-effective handwritten math grading, Student ID double-checking,
 * and Assignment Code detection on untagged PDFs.
 *
 * Supports both single-student PDFs and multi-student copier batches, and uses
 * Anthropic's Files API automatically for large PDFs (> 20 MB).
 */

const CLAUDE_GRADE_MODEL = 'claude-haiku-4-5';
const CLAUDE_GRADE_FALLBACK_MODELS = ['claude-haiku-4-5-20251001', 'claude-sonnet-4-6'];
const CLAUDE_FAST_MODEL = 'claude-haiku-4-5';
const CLAUDE_FAST_FALLBACK_MODELS = ['claude-haiku-4-5-20251001', 'claude-sonnet-4-6'];
const CLAUDE_API_VERSION_ = '2023-06-01';
const CLAUDE_FILES_BETA_ = 'files-api-2025-04-14';

function modelTier_(modelName) {
  return /haiku/i.test(String(modelName || '')) ? 'haiku' : 'sonnet';
}

/**
 * Exact JSON tool schema for forced structured output during math grading.
 */
const CLAUDE_GRADING_TOOL_SCHEMA = {
  type: 'object',
  properties: {
    assignmentCode: { type: 'string' },
    assignmentTitle: { type: 'string' },
    submissions: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          studentId: { type: 'string' },
          studentName: { type: 'string' },
          assignmentCode: { type: 'string' },
          assignmentTitle: { type: 'string' },
          confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
          questions: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                orderIndex: { type: 'integer' },
                standard: { type: 'string' },
                studentAnswer: { type: 'string' },
                workShown: { type: 'string' },
                isCorrect: { type: 'boolean' },
                pointsEarned: { type: 'number' },
                pointsPossible: { type: 'number' },
                feedback: { type: 'string' }
              },
              required: [
                'orderIndex',
                'studentAnswer',
                'workShown',
                'isCorrect',
                'pointsEarned',
                'pointsPossible',
                'feedback'
              ]
            }
          }
        },
        required: ['studentId', 'confidence', 'questions']
      }
    }
  },
  required: ['submissions']
};

/**
 * Exact JSON tool schema for the independent Student ID double-check pass (Haiku).
 */
const CLAUDE_ID_CHECK_TOOL_SCHEMA = {
  type: 'object',
  properties: {
    students: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          studentId: { type: 'string' }
        },
        required: ['studentId']
      }
    }
  },
  required: ['students']
};

/**
 * Exact JSON tool schema for detecting assignment codes on unnamed PDFs (Haiku).
 */
const CLAUDE_IDENTIFY_TOOL_SCHEMA = {
  type: 'object',
  properties: {
    worksheets: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          assignmentCode: { type: 'string' },
          assignmentTitle: { type: 'string' }
        },
        required: ['assignmentCode', 'assignmentTitle']
      }
    }
  },
  required: ['worksheets']
};

/**
 * Published Anthropic API rates in US dollars per million tokens.
 * Override without editing code via Script Properties:
 *   CLAUDE_SONNET_PRICE_INPUT_PER_MILLION, CLAUDE_SONNET_PRICE_OUTPUT_PER_MILLION,
 *   CLAUDE_HAIKU_PRICE_INPUT_PER_MILLION,  CLAUDE_HAIKU_PRICE_OUTPUT_PER_MILLION
 */
const CLAUDE_SONNET_PRICE_IN = 3.00;
const CLAUDE_SONNET_PRICE_OUT = 15.00;
const CLAUDE_SONNET_PRICE_CACHE_WRITE = 3.75;
const CLAUDE_SONNET_PRICE_CACHE_READ = 0.30;

const CLAUDE_HAIKU_PRICE_IN = 1.00;
const CLAUDE_HAIKU_PRICE_OUT = 5.00;
const CLAUDE_HAIKU_PRICE_CACHE_WRITE = 1.25;
const CLAUDE_HAIKU_PRICE_CACHE_READ = 0.10;

// Tokens used by Claude calls during the current run (reset when grading starts)
var CLAUDE_USAGE_ = {
  sonnet: { calls: 0, input: 0, output: 0, cacheWrite: 0, cacheRead: 0 },
  haiku: { calls: 0, input: 0, output: 0, cacheWrite: 0, cacheRead: 0 }
};

function resetClaudeUsage_() {
  CLAUDE_USAGE_ = {
    sonnet: { calls: 0, input: 0, output: 0, cacheWrite: 0, cacheRead: 0 },
    haiku: { calls: 0, input: 0, output: 0, cacheWrite: 0, cacheRead: 0 }
  };
}

// Legacy alias kept for any callers referencing the old name
const resetGeminiUsage_ = resetClaudeUsage_;

/**
 * Adds one Claude response's token counts to the hybrid Sonnet + Haiku totals.
 */
function recordClaudeUsage_(tier, usage) {
  const bucket = (tier === 'haiku') ? CLAUDE_USAGE_.haiku : CLAUDE_USAGE_.sonnet;
  const u = usage || {};
  bucket.calls++;
  bucket.input += Number(u.input_tokens) || 0;
  bucket.output += Number(u.output_tokens) || 0;
  bucket.cacheWrite += Number(u.cache_creation_input_tokens) || 0;
  bucket.cacheRead += Number(u.cache_read_input_tokens) || 0;
}

/**
 * One-line summary of what the current run's hybrid Claude calls cost, or '' if none ran.
 */
function describeClaudeUsage_() {
  const s = CLAUDE_USAGE_.sonnet;
  const h = CLAUDE_USAGE_.haiku;
  const totalCalls = s.calls + h.calls;
  if (totalCalls === 0) return '';

  const props = PropertiesService.getScriptProperties();
  const sInRate = Number(props.getProperty('CLAUDE_SONNET_PRICE_INPUT_PER_MILLION')) || CLAUDE_SONNET_PRICE_IN;
  const sOutRate = Number(props.getProperty('CLAUDE_SONNET_PRICE_OUTPUT_PER_MILLION')) || CLAUDE_SONNET_PRICE_OUT;
  const hInRate = Number(props.getProperty('CLAUDE_HAIKU_PRICE_INPUT_PER_MILLION')) || CLAUDE_HAIKU_PRICE_IN;
  const hOutRate = Number(props.getProperty('CLAUDE_HAIKU_PRICE_OUTPUT_PER_MILLION')) || CLAUDE_HAIKU_PRICE_OUT;

  const sonnetDollars = (
    s.input * sInRate +
    s.output * sOutRate +
    s.cacheWrite * CLAUDE_SONNET_PRICE_CACHE_WRITE +
    s.cacheRead * CLAUDE_SONNET_PRICE_CACHE_READ
  ) / 1000000;

  const haikuDollars = (
    h.input * hInRate +
    h.output * hOutRate +
    h.cacheWrite * CLAUDE_HAIKU_PRICE_CACHE_WRITE +
    h.cacheRead * CLAUDE_HAIKU_PRICE_CACHE_READ
  ) / 1000000;

  const totalDollars = sonnetDollars + haikuDollars;
  const cents = totalDollars * 100;
  const totalTokens = s.input + s.output + s.cacheWrite + s.cacheRead + h.input + h.output + h.cacheWrite + h.cacheRead;
  if (totalTokens === 0) {
    return `💲 AI usage: ${totalCalls} Claude request(s); token counts were not reported.`;
  }

  const withCommas = n => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const costText = cents < 1 ? 'under 1¢' : (cents < 100 ? `about ${Math.round(cents)}¢` : `about $${totalDollars.toFixed(2)}`);

  const breakdown = [];
  if (s.calls > 0) {
    breakdown.push(`Sonnet: ${withCommas(s.input + s.cacheWrite + s.cacheRead)} in / ${withCommas(s.output)} out`);
  }
  if (h.calls > 0) {
    breakdown.push(`Haiku: ${withCommas(h.input + h.cacheWrite + h.cacheRead)} in / ${withCommas(h.output)} out`);
  }

  return `💲 Claude cost for this run: ${costText} (${breakdown.join('; ')}; ${totalCalls} request(s)).`;
}

// Legacy alias kept for any callers referencing the old name
const describeGeminiUsage_ = describeClaudeUsage_;

/**
 * PDFs up to 20 MB travel inline as base64 documents (~26.7 MB encoded, under
 * Anthropic's 32 MB request limit). Larger PDFs are uploaded once via the
 * Anthropic Files API and referenced by file_id.
 */
const INLINE_PDF_MAX_BYTES = 20 * 1024 * 1024;

function getClaudeGraderSettings_() {
  const props = PropertiesService.getScriptProperties();
  const apiKey = String(props.getProperty('ANTHROPIC_API_KEY') || '').trim();
  if (!apiKey) {
    throw new Error("Claude API Key is not set. Please go to '📐 Math Autograder ➔ ⚙️ Set Claude API Key'.");
  }
  return {
    apiKey: apiKey,
    gradeModel: String(props.getProperty('CLAUDE_GRADER_MODEL') || CLAUDE_GRADE_MODEL).trim(),
    fastModel: String(props.getProperty('CLAUDE_FAST_MODEL') || CLAUDE_FAST_MODEL).trim(),
    // Independent ID double-check (Haiku) is on unless ID_CHECK is set to "off"
    idCheck: String(props.getProperty('ID_CHECK') || 'on').trim().toLowerCase() !== 'off'
  };
}

/**
 * Gets a scanned PDF ready to send to Claude, once per file. Small PDFs travel
 * inline with prompt caching enabled; large ones (> 20 MB) are uploaded once
 * via the Anthropic Files API and deleted when release() runs.
 * @returns {{block: Object, usesFilesApi: boolean, release: Function}}
 */
function preparePdfForClaude_(pdfBlob) {
  const settings = getClaudeGraderSettings_();
  const bytes = pdfBlob.getBytes();
  if (bytes.length <= INLINE_PDF_MAX_BYTES) {
    return {
      block: {
        type: 'document',
        source: {
          type: 'base64',
          media_type: 'application/pdf',
          data: Utilities.base64Encode(bytes)
        },
        cache_control: { type: 'ephemeral' }
      },
      usesFilesApi: false,
      release: function() {}
    };
  }
  const uploadedId = uploadPdfToClaude_(settings.apiKey, pdfBlob);
  return {
    block: {
      type: 'document',
      source: {
        type: 'file',
        file_id: uploadedId
      },
      cache_control: { type: 'ephemeral' }
    },
    usesFilesApi: true,
    release: function() { deleteClaudeFile_(settings.apiKey, uploadedId); }
  };
}

/**
 * Uploads a large PDF (> 20 MB) to the Anthropic Files API via multipart form data.
 */
function uploadPdfToClaude_(apiKey, pdfBlob) {
  const safeName = String((pdfBlob.getName && pdfBlob.getName()) || 'scan.pdf').slice(0, 120);
  const fileBlob = pdfBlob.setName ? pdfBlob.setName(safeName) : pdfBlob;
  const resp = UrlFetchApp.fetch('https://api.anthropic.com/v1/files', {
    method: 'post',
    headers: {
      'x-api-key': apiKey,
      'anthropic-version': CLAUDE_API_VERSION_,
      'anthropic-beta': CLAUDE_FILES_BETA_
    },
    payload: {
      file: fileBlob
    },
    muteHttpExceptions: true
  });
  const code = resp.getResponseCode();
  if (code !== 200 && code !== 201) {
    throw new Error(`Could not upload large PDF to Claude Files API (Status ${code}): ${resp.getContentText().slice(0, 250)}`);
  }
  const parsed = JSON.parse(resp.getContentText() || '{}');
  if (!parsed.id) {
    throw new Error('Claude Files API did not return a file ID for the uploaded PDF.');
  }
  return parsed.id;
}

function deleteClaudeFile_(apiKey, fileId) {
  if (!fileId) return;
  try {
    UrlFetchApp.fetch(`https://api.anthropic.com/v1/files/${encodeURIComponent(fileId)}`, {
      method: 'delete',
      headers: {
        'x-api-key': apiKey,
        'anthropic-version': CLAUDE_API_VERSION_,
        'anthropic-beta': CLAUDE_FILES_BETA_
      },
      muteHttpExceptions: true
    });
  } catch (e) {
    console.warn('Could not delete uploaded PDF from Claude Files API:', e);
  }
}

/**
 * Builds the grading instructions, including every answer key that may apply.
 */
function buildGradingPrompt_(manifests) {
  let promptText = `You are an expert automated grading system for middle school math worksheets (Worksheet Maker 2.0) scanned at 300 DPI.
Your job is to read the handwritten student submission(s) in this PDF and grade each student's work with high accuracy.

LAYOUT & HEADER EXTRACTION RULES:
1. STUDENT ID ("studentId"):
   - Look in the top-right header area directly to the left of the QR code for the large box labeled "STUDENT ID #" (or "ID #").
   - Copy the exact 2-digit or 3-digit number written inside the box, keeping any leading zero. Strip any leading "#" or spaces.
   - If the box is blank or you cannot read it with confidence, return "". Never guess a number.
2. STUDENT NAME ("studentName"):
   - Privacy-safe OCR worksheets only use the Student ID box and do not have a Name line; return "" unless a legacy worksheet has a handwritten name.
3. ASSIGNMENT CODE ("assignmentCode"):
   - Copy the printed Assignment Code in the top-right corner next to the QR code or in the header, exactly as printed on that student's page.
   - If you cannot read it, return "". Never fill it in from memory or from these instructions.
4. ASSIGNMENT TITLE ("assignmentTitle"):
   - Copy the exact printed assignment title in the header. If you cannot read it, return "".
5. MULTI-PAGE / COPIER BATCH SUPPORT:
   - A single PDF file may contain ONE student's worksheet (1 or 2 pages) OR a stack of MULTIPLE students' worksheets scanned together at the copier.
   - Group pages belonging to the same student together, and output one entry per student in the "submissions" array, in the order the students appear in the PDF.

GRADING & MATHEMATICAL EQUIVALENCE RULES:
For each question on the student's worksheet:
- Use the question's number as "orderIndex". When an Official Answer Key is given below, return exactly one entry for every question in the key, using the key's order_index, even if the student left it blank (then "studentAnswer" is "" and "pointsEarned" is 0).
- Identify the NJSLS / Common Core Standard from the Official Answer Key or the standard badge printed on the question header, and return it as "standard".
- Read the student's final answer in the "FINAL ANSWER" box (or selected bubble A/B/C/D for multiple choice). Write down what the student actually wrote, even when it is wrong; do not replace it with the expected answer.
- Mathematical Equivalence: Accept mathematically equivalent answers (for example a decimal and its equal fraction, or an answer with and without "x =") unless the prompt or rubric explicitly requires a specific form (such as simplest fraction form).

SCRATCH WORK & PARTIAL CREDIT (apply to EVERY question, not only correct ones):
- The scratch work in the open workspace above the answer box is part of the student's answer. Read it for every question BEFORE deciding the score, and describe what you saw in "workShown" in AT MOST 8 words (for example "set up equation, divided both sides"). Use "no work shown" only when the workspace is truly empty.
- Full credit: the final answer is correct or mathematically equivalent.
- Answer outside the box: if the "FINAL ANSWER" box is empty but the student clearly reached a final answer in the workspace (for example it is circled, boxed, underlined, or is the last line of the work), treat that as the student's final answer. Record it in "studentAnswer", say in the feedback that it was found in the work area, and give full credit if it is correct. Only report a blank answer when no final answer appears anywhere for that question.
- Partial credit: when the final answer is wrong, incomplete or blank, go through the question's rubric notes one step at a time and award the points for every step the student's work clearly shows done correctly. For example, on a 2-point question whose rubric gives 1 point for the setup and 1 point for the result, a correct setup followed by a calculation slip earns 1 point.
- Award a rubric step only for something the student actually wrote. If a step describes what the student should recognise or understand, give the point only when the written work or the answer shows it. Never give a point merely because a number from the question was left unchanged or copied; the answer must also show the change the question asks for.
- If a question has no rubric notes, award up to half of its points when the work shows a correct method that went wrong through a small calculation, sign or copying slip.
- Do not award partial credit for a wrong answer with no supporting work, and never give more than the question's points.
- Diagnostic Feedback (KEEP IT SHORT, output length is limited): for a full-credit question, "feedback" must be exactly "Correct [STANDARD]". For any other question write ONE short sentence (max 20 words) saying which steps were earned and where the work went wrong, ending with the standard code in square brackets.

CONFIDENCE ("confidence"), one value per student:
- "high": the Student ID and every answer were clearly legible.
- "medium": one or two characters were unclear but you are fairly sure of your reading.
- "low": the Student ID or any answer was hard to read, smudged, cut off or ambiguous.

Output ONLY valid JSON: an object with "assignmentCode", "assignmentTitle" and a "submissions" array.
Each submission has "studentId", "studentName", "assignmentCode", "assignmentTitle", "confidence" and a "questions" array.
Each question has "orderIndex" (number), "standard", "studentAnswer", "workShown", "isCorrect" (true/false), "pointsEarned" (number), "pointsPossible" (number) and "feedback".`;

  if (manifests.length > 1) {
    promptText += `\n\nMORE THAN ONE ASSIGNMENT: this PDF contains worksheets for ${manifests.length} different assignments. For each student, read the Assignment Code printed on that student's page, set "assignmentCode" to it, and grade that student ONLY against the answer key with the same Short Code below.`;
  }

  manifests.forEach(manifest => {
    const wsInfo = manifest.worksheet || {};
    const keyForPrompt = (manifest.questions || []).map(q => ({
      order_index: q.order_index,
      page_number: q.page_number,
      question_type: q.question_type,
      standard: q.standard,
      prompt: q.prompt,
      options: q.options,
      correct_answer: q.correct_answer,
      acceptable_alternatives: q.acceptable_alternatives,
      points: q.points,
      rubric_notes: q.rubric_notes
    }));
    promptText += `\n\nOFFICIAL WORKSHEET METADATA:\nTitle: ${wsInfo.title || 'Math Assignment'}\nShort Code: ${wsInfo.short_code || ''}\nTotal Pages per Student: ${wsInfo.total_pages || 1}\n\nOFFICIAL ANSWER KEY & RUBRIC (Short Code ${wsInfo.short_code || ''}):\n${JSON.stringify(keyForPrompt, null, 2)}`;
  });

  return promptText;
}

/**
 * Instructions for the independent Haiku ID check: read each student's ID and nothing else.
 */
function buildIdCheckPrompt_() {
  return `This PDF contains one or more students' printed math worksheets. A student's worksheet may have several pages; only its first page has the header.
For each student's worksheet, in page order, copy "studentId": the number written in the box labeled "STUDENT ID #" (or "ID #") in the top-right header. Keep leading zeros. Use "" if it is blank or unreadable. Never guess.
Read nothing else. Output ONLY valid JSON: { "students": [ { "studentId": "" } ] }`;
}

/**
 * Grades a scanned PDF using Hybrid Claude Vision:
 *  - Claude Sonnet grades student work against the Supabase answer key(s).
 *  - Claude Haiku runs in parallel (when ID check is on) to independently verify Student IDs.
 *
 * @param {Blob|{block: Object, usesFilesApi: boolean, release: Function}} pdf
 * @param {Object|Object[]} manifestOrList
 * @returns {Object} `{ assignmentCode, assignmentTitle, submissions, notes }`
 */
function gradeWorksheetWithClaude(pdf, manifestOrList) {
  requireTeacher_();
  const settings = getClaudeGraderSettings_();
  const manifests = (Array.isArray(manifestOrList) ? manifestOrList : [manifestOrList]).filter(Boolean);

  const prepared = pdf && pdf.block ? pdf : preparePdfForClaude_(pdf);
  try {
    const jobs = [
      {
        tier: modelTier_(settings.gradeModel),
        model: settings.gradeModel,
        fallbackModels: CLAUDE_GRADE_FALLBACK_MODELS,
        maxTokens: 32000,
        promptText: buildGradingPrompt_(manifests),
        toolName: 'submit_grading_results',
        toolDescription: 'Submit structured grading results for all student worksheets in this PDF.',
        toolSchema: CLAUDE_GRADING_TOOL_SCHEMA
      }
    ];
    if (settings.idCheck) {
      jobs.push({
        tier: modelTier_(settings.fastModel),
        model: settings.fastModel,
        fallbackModels: CLAUDE_FAST_FALLBACK_MODELS,
        maxTokens: 4096,
        promptText: buildIdCheckPrompt_(),
        toolName: 'submit_student_ids',
        toolDescription: 'Submit the list of student ID numbers read from each worksheet header in page order.',
        toolSchema: CLAUDE_ID_CHECK_TOOL_SCHEMA
      });
    }

    const results = callClaudeJobs_(settings.apiKey, prepared, jobs);
    if (results[0].error) throw results[0].error;

    const graded = normalizeGradeResult_(results[0].value, manifests);
    graded.notes = [];
    if (settings.idCheck && results[1]) {
      if (results[1].error) {
        graded.notes.push('ID check failed, so student IDs were not double-checked: ' + String(results[1].error.message || results[1].error).slice(0, 120));
      } else {
        applyIdCheck_(graded, results[1].value);
      }
    }
    return graded;
  } finally {
    if (prepared !== pdf && typeof prepared.release === 'function') prepared.release();
  }
}

/**
 * Asks Claude Haiku only which assignment(s) a scanned PDF contains, without grading.
 * Used when neither the teacher nor the file name says which answer key applies.
 * @param {Blob|{block: Object, usesFilesApi: boolean, release: Function}} pdf
 * @returns {Array<{assignmentCode: string, assignmentTitle: string}>}
 */
function identifyWorksheetWithClaude_(pdf) {
  const settings = getClaudeGraderSettings_();
  const promptText = `This PDF is a scan of one or more printed math worksheets.
Each worksheet has a printed Assignment Code in the top-right header next to a QR code (a short code of letters and digits, sometimes with a hyphen) and a printed assignment title in the header.

Look at every page and list each DISTINCT Assignment Code that appears, with the printed title of that worksheet.
Copy the code and title exactly as printed. Do not guess: if a code cannot be read, leave it out.

Output ONLY valid JSON in this shape:
{ "worksheets": [ { "assignmentCode": "", "assignmentTitle": "" } ] }`;

  const prepared = pdf && pdf.block ? pdf : preparePdfForClaude_(pdf);
  let parsed;
  try {
    parsed = callClaudeForStructuredJson_(settings.apiKey, {
      tier: modelTier_(settings.fastModel),
      model: settings.fastModel,
      fallbackModels: CLAUDE_FAST_FALLBACK_MODELS,
      maxTokens: 4096,
      promptText: promptText,
      toolName: 'submit_worksheet_ids',
      toolDescription: 'Submit the distinct Assignment Codes and printed titles found on pages of this PDF.',
      toolSchema: CLAUDE_IDENTIFY_TOOL_SCHEMA
    }, prepared);
  } finally {
    if (prepared !== pdf && typeof prepared.release === 'function') prepared.release();
  }

  const list = Array.isArray(parsed) ? parsed : (Array.isArray(parsed.worksheets) ? parsed.worksheets : [parsed]);
  const seen = {};
  const worksheets = [];
  list.forEach(w => {
    const code = String((w && w.assignmentCode) || '').trim().toUpperCase();
    if (!code || seen[code]) return;
    seen[code] = true;
    worksheets.push({ assignmentCode: code, assignmentTitle: String((w && w.assignmentTitle) || '').trim() });
  });
  return worksheets;
}

/**
 * Builds an Anthropic `/v1/messages` `UrlFetchApp` request object.
 */
function buildClaudeRequestOptions_(apiKey, model, maxTokens, promptText, pdfPrepared, toolOpts) {
  const headers = {
    'x-api-key': apiKey,
    'anthropic-version': CLAUDE_API_VERSION_
  };
  if (pdfPrepared && pdfPrepared.usesFilesApi) {
    headers['anthropic-beta'] = CLAUDE_FILES_BETA_;
  }

  const body = {
    model: model,
    max_tokens: maxTokens || 16384,
    temperature: 0,
    system: toolOpts && toolOpts.toolName
      ? `You are a precise automated math worksheet vision engine. Inspect the attached PDF carefully and return all extracted data by calling the "${toolOpts.toolName}" tool.`
      : 'You are a precise automated math worksheet vision engine. Inspect the attached PDF carefully and respond with ONLY valid raw JSON matching the schema in the prompt.',
    messages: [
      {
        role: 'user',
        content: [
          pdfPrepared.block,
          { type: 'text', text: promptText }
        ]
      }
    ]
  };

  if (toolOpts && toolOpts.toolName && toolOpts.toolSchema) {
    body.tools = [
      {
        name: toolOpts.toolName,
        description: toolOpts.toolDescription || 'Return structured JSON output.',
        input_schema: toolOpts.toolSchema
      }
    ];
    body.tool_choice = {
      type: 'tool',
      name: toolOpts.toolName
    };
  }

  return {
    method: 'post',
    contentType: 'application/json',
    headers: headers,
    payload: JSON.stringify(body),
    muteHttpExceptions: true
  };
}

/**
 * Reads one successful Claude `/v1/messages` reply: records hybrid usage, checks
 * stop reasons, and extracts either the tool_use JSON object or raw text JSON.
 */
function parseClaudeReply_(response, tier, expectedToolName) {
  const resJson = JSON.parse(response.getContentText());
  recordClaudeUsage_(tier, resJson.usage);

  if (resJson.stop_reason === 'max_tokens') {
    const truncErr = new Error('Claude ran out of room before finishing its reply. Scan fewer worksheets into one PDF and try again.');
    truncErr.noRetry = true; // a repeat would hit the same limit and double the cost
    throw truncErr;
  }
  if (resJson.stop_reason === 'refusal') {
    throw new Error('Claude declined to process this PDF.');
  }

  const blocks = Array.isArray(resJson.content) ? resJson.content : [];
  if (expectedToolName) {
    const toolBlock = blocks.find(b => b && b.type === 'tool_use' && b.name === expectedToolName && b.input);
    if (toolBlock && typeof toolBlock.input === 'object') {
      return toolBlock.input;
    }
  }
  const anyTool = blocks.find(b => b && b.type === 'tool_use' && b.input && typeof b.input === 'object');
  if (anyTool) {
    return anyTool.input;
  }

  const text = blocks
    .filter(b => b && b.type === 'text' && b.text)
    .map(b => b.text)
    .join('\n')
    .trim();
  if (!text) {
    throw new Error('No response generated from Claude Vision.');
  }
  return parseGradingJson_(text);
}

/**
 * Fires multiple Claude requests concurrently about the same PDF (e.g. Sonnet grading
 * + Haiku ID check). Any request that fails on the parallel pass retries individually
 * with model fallbacks and backoff.
 */
function callClaudeJobs_(apiKey, pdfPrepared, jobs) {
  const endpoint = 'https://api.anthropic.com/v1/messages';
  let responses = [];
  try {
    responses = UrlFetchApp.fetchAll(jobs.map(job => Object.assign(
      { url: endpoint },
      buildClaudeRequestOptions_(apiKey, job.model, job.maxTokens, job.promptText, pdfPrepared, {
        toolName: job.toolName,
        toolDescription: job.toolDescription,
        toolSchema: job.toolSchema
      })
    )));
  } catch (e) {
    responses = [];
  }

  return jobs.map((job, i) => {
    const response = responses[i];
    try {
      if (response && response.getResponseCode() === 200) {
        try {
          return { value: parseClaudeReply_(response, modelTier_(job.model), job.toolName) };
        } catch (parseErr) {
          if (parseErr && parseErr.noRetry) throw parseErr;
        }
      }
      return { value: callClaudeForStructuredJson_(apiKey, job, pdfPrepared) };
    } catch (err) {
      return { error: err };
    }
  });
}

/**
 * Sends a prompt + PDF to Claude `/v1/messages` with fallback models (404),
 * transient retry backoff (429 / 500 / 503 / 529), and a plain-JSON fallback on 400.
 */
function callClaudeForStructuredJson_(apiKey, job, pdfPrepared) {
  const endpoint = 'https://api.anthropic.com/v1/messages';
  const configuredModel = job.model;
  const fallbacks = Array.isArray(job.fallbackModels) ? job.fallbackModels : [];
  const modelsToTry = [configuredModel, ...fallbacks.filter(m => m !== configuredModel)];
  const busyWaitsMs = [4000, 12000];

  const toolOpts = (job.toolName && job.toolSchema)
    ? { toolName: job.toolName, toolDescription: job.toolDescription, toolSchema: job.toolSchema }
    : null;

  let response = null;
  let status = 0;
  let usedModel = configuredModel;

  for (const modelName of modelsToTry) {
    usedModel = modelName;
    let useTools = Boolean(toolOpts);
    for (let attempt = 0; ; attempt++) {
      const options = buildClaudeRequestOptions_(
        apiKey,
        modelName,
        job.maxTokens,
        job.promptText,
        pdfPrepared,
        useTools ? toolOpts : null
      );
      response = UrlFetchApp.fetch(endpoint, options);
      status = response.getResponseCode();

      if ((status === 429 || status === 500 || status === 503 || status === 529) && attempt < busyWaitsMs.length) {
        Utilities.sleep(busyWaitsMs[attempt]);
        continue;
      }
      if (status === 400 && useTools) {
        useTools = false;
        attempt = -1;
        continue;
      }
      break;
    }
    if (status !== 404) break;
  }

  if (status !== 200) {
    throw new Error(`Claude API Error (Status ${status}): ${response.getContentText().slice(0, 300)}`);
  }
  return parseClaudeReply_(response, modelTier_(usedModel), job.toolName);
}

/**
 * Parses the model's text JSON reply, tolerating a ```json code fence around it.
 */
function parseGradingJson_(text) {
  const cleaned = String(text).trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  try {
    return JSON.parse(cleaned);
  } catch (e) {
    throw new Error(`Claude returned a reply that is not valid JSON: ${cleaned.slice(0, 200)}`);
  }
}

/**
 * Normalizes the model reply so callers always receive
 * `{ assignmentCode, assignmentTitle, submissions: [...] }`, with every
 * submission's totals recomputed in code from its questions.
 * Each submission gets `manifest`: the answer key it was scored against, or
 * null when it carries a code that matches none of the keys (mixed stacks).
 * An assignment code the model could not read comes back as "" (never a guess).
 */
function normalizeGradeResult_(parsed, manifestOrList) {
  const manifests = (Array.isArray(manifestOrList) ? manifestOrList : [manifestOrList]).filter(Boolean);
  const cleanCode = v => String(v || '').trim().toUpperCase();
  const cleanTitle = v => String(v || '').trim();

  // The model occasionally returns one flat submission instead of a "submissions" array
  const rawSubmissions = Array.isArray(parsed.submissions) && parsed.submissions.length > 0
    ? parsed.submissions
    : [parsed];

  const topCode = cleanCode(parsed.assignmentCode || rawSubmissions[0].assignmentCode);
  const topTitle = cleanTitle(parsed.assignmentTitle || rawSubmissions[0].assignmentTitle);

  const byCode = {};
  manifests.forEach(m => { byCode[cleanCode(m.worksheet && m.worksheet.short_code)] = m; });

  return {
    assignmentCode: topCode,
    assignmentTitle: topTitle,
    submissions: rawSubmissions.map(s => {
      const pageCode = cleanCode(s.assignmentCode) || topCode;
      const manifest = manifests.length === 1 ? manifests[0] : (byCode[pageCode] || null);
      return {
        ...scoreSubmission_(s, getAnswerKeyDetails_(manifest)),
        assignmentCode: pageCode,
        assignmentTitle: cleanTitle(s.assignmentTitle) || topTitle,
        manifest: manifest
      };
    })
  };
}

/**
 * Maps each question's order_index to what the key says about it.
 * @returns {Object|null} e.g. { 1: {points, type, expected, rubric}, ... }, or null without a key
 */
function getAnswerKeyDetails_(manifest) {
  if (!manifest || !Array.isArray(manifest.questions) || manifest.questions.length === 0) return null;
  const details = {};
  manifest.questions.forEach(q => {
    const value = Number(q.points);
    if (q.order_index == null || !isFinite(value)) return;
    const alternatives = Array.isArray(q.acceptable_alternatives) ? q.acceptable_alternatives : [];
    details[q.order_index] = {
      points: value,
      type: String(q.question_type || '').toLowerCase(),
      expected: [q.correct_answer].concat(alternatives).map(v => String(v === undefined || v === null ? '' : v).trim()).filter(Boolean),
      rubric: String(q.rubric_notes || '')
    };
  });
  return Object.keys(details).length > 0 ? details : null;
}

/**
 * Maps each question's order_index to its point value from the answer key.
 * @returns {Object|null} e.g. { 1: 2, 2: 1 }, or null when there is no answer key
 */
function getAnswerKeyPoints_(manifest) {
  const details = getAnswerKeyDetails_(manifest);
  if (!details) return null;
  const points = {};
  Object.keys(details).forEach(n => { points[n] = details[n].points; });
  return points;
}

/** "A", "(b)", "C) 14" -> the choice letter; otherwise ''. */
function choiceLetter_(value) {
  const m = String(value || '').trim().match(/^\(?\s*([A-D])\s*\)?(?=$|[\s.):,-])/i);
  return m ? m[1].toUpperCase() : '';
}

/** Lower-case, spaceless form of an answer for exact comparison. */
function canonicalAnswerText_(value) {
  return String(value || '')
    .replace(/[−–—]/g, '-')
    .toLowerCase()
    .replace(/\s+/g, '')
    .replace(/^[a-z]=/, '')
    .replace(/\$/g, '')
    .replace(/\.$/, '');
}

/**
 * Reads a written answer as a single number when it plainly is one:
 * "12", "-8", "x = 5", "$42", "15%", "0.5", ".5", "3/4", "7 7/8", "12 bouquets".
 * Lists, coordinates and expressions return null.
 */
function parseAnswerNumber_(value) {
  let t = String(value || '').trim()
    .replace(/[−–—]/g, '-')
    .replace(/^[a-z]\s*=\s*/i, '')
    .replace(/\$/g, '')
    .trim();
  if (/^-?\d{1,3}(,\d{3})+(\.\d+)?/.test(t)) t = t.replace(/,(?=\d{3})/g, '');
  t = t.replace(/\s*(%|percent|degrees?|°.*|\^\\circ.*|[a-z][a-z ]*)$/i, '').trim();

  let m = t.match(/^(-?)(\d+)\s+(\d+)\/(\d+)$/);
  if (m) {
    const whole = Number(m[2]) + Number(m[3]) / Number(m[4]);
    return Number(m[4]) === 0 ? null : (m[1] ? -whole : whole);
  }
  m = t.match(/^(-?\d*\.?\d+)\/(-?\d*\.?\d+)$/);
  if (m) {
    return Number(m[2]) === 0 ? null : Number(m[1]) / Number(m[2]);
  }
  if (/^-?(\d+\.?\d*|\.\d+)$/.test(t)) return Number(t);
  return null;
}

/**
 * Compares a student's written answer with the key in code, without the AI.
 * @returns {string} 'match', 'mismatch', or 'unknown' when code cannot tell
 */
function checkAnswerAgainstKey_(studentAnswer, keyQuestion) {
  const answer = String(studentAnswer || '').trim();
  if (!answer || answer === '—' || !keyQuestion || keyQuestion.expected.length === 0) return 'unknown';

  if (keyQuestion.type === 'multiple_choice') {
    const keyLetter = keyQuestion.expected.map(choiceLetter_).filter(Boolean)[0];
    const studentLetter = choiceLetter_(answer);
    if (keyLetter && studentLetter) return keyLetter === studentLetter ? 'match' : 'mismatch';
  }

  const studentText = canonicalAnswerText_(answer);
  if (keyQuestion.expected.some(e => canonicalAnswerText_(e) === studentText)) return 'match';

  if (keyQuestion.type === 'numeric' || keyQuestion.type === 'fraction') {
    const studentNumber = parseAnswerNumber_(answer);
    const keyNumbers = keyQuestion.expected.map(parseAnswerNumber_).filter(n => n !== null);
    if (studentNumber !== null && keyNumbers.length > 0) {
      const equal = keyNumbers.some(k => Math.abs(k - studentNumber) <= 1e-9 * Math.max(1, Math.abs(k)));
      if (equal) return /simplest|simplif|lowest terms|reduced/i.test(keyQuestion.rubric) ? 'unknown' : 'match';
      return 'mismatch';
    }
  }
  return 'unknown';
}

/**
 * Compares the Haiku ID check with the IDs the Sonnet grading read saw, paper by paper in
 * page order, and marks every paper whose ID was read differently.
 */
function applyIdCheck_(graded, idCheck) {
  const students = Array.isArray(idCheck && idCheck.students) ? idCheck.students : [];
  const subs = graded.submissions;
  subs.forEach(s => { s.reviewNotes = s.reviewNotes || []; });

  if (students.length !== subs.length) {
    subs.forEach(s => s.reviewNotes.push(`ID check found ${students.length} student(s) in this PDF, grading found ${subs.length}`));
    return;
  }

  const idKey = v => normalizeStudentIdKey(String(v || '').replace(/^#/, '').trim());
  subs.forEach((s, i) => {
    const other = String(students[i].studentId || '').replace(/^#/, '').trim();
    if (idKey(s.studentId) !== idKey(other)) {
      s.reviewNotes.push(`ID check read ${other || 'blank'}`);
    }
  });
}

/**
 * Recomputes a submission's totals from its questions instead of trusting the
 * model's arithmetic.
 */
function scoreSubmission_(submission, keyDetails) {
  const keyPoints = keyDetails
    ? Object.keys(keyDetails).reduce((acc, n) => { acc[n] = keyDetails[n].points; return acc; }, {})
    : null;
  const round2 = n => Math.round(n * 100) / 100;
  const toNumber = v => {
    const n = parseFloat(v);
    return isFinite(n) ? n : 0;
  };
  const sum = values => round2(values.reduce((total, v) => total + v, 0));
  const rawQuestions = Array.isArray(submission.questions) ? submission.questions : [];

  if (!keyPoints) {
    if (rawQuestions.length === 0) {
      return {
        ...submission,
        questions: [],
        missingQuestions: [],
        totalScore: toNumber(submission.totalScore),
        totalPossible: toNumber(submission.totalPossible)
      };
    }
    const questions = rawQuestions.map(q => {
      const pointsPossible = Math.max(0, toNumber(q.pointsPossible));
      const pointsEarned = Math.min(Math.max(0, toNumber(q.pointsEarned)), pointsPossible);
      return { ...q, pointsEarned: round2(pointsEarned), pointsPossible: round2(pointsPossible) };
    });
    return {
      ...submission,
      questions: questions,
      missingQuestions: [],
      totalScore: sum(questions.map(q => q.pointsEarned)),
      totalPossible: sum(questions.map(q => q.pointsPossible))
    };
  }

  const keyNumbers = Object.keys(keyPoints).map(Number).sort((x, y) => x - y);

  const byNumber = {};
  rawQuestions.forEach(q => {
    const n = parseInt(q.orderIndex, 10);
    if (keyPoints[n] !== undefined && byNumber[n] === undefined) byNumber[n] = q;
  });
  if (Object.keys(byNumber).length === 0 && rawQuestions.length === keyNumbers.length) {
    keyNumbers.forEach((n, i) => { byNumber[n] = rawQuestions[i]; });
  }

  const missingQuestions = [];
  const keyCheckWarnings = [];
  const questions = keyNumbers.map(n => {
    const pointsPossible = round2(keyPoints[n]);
    const q = byNumber[n];
    if (!q) {
      missingQuestions.push(n);
      return {
        orderIndex: n,
        studentAnswer: '',
        isCorrect: false,
        pointsEarned: 0,
        pointsPossible: pointsPossible,
        feedback: 'Not graded: the AI did not return this question.',
        notGraded: true
      };
    }
    let pointsEarned = Math.min(Math.max(0, toNumber(q.pointsEarned)), pointsPossible);
    let feedback = String(q.feedback || '');
    let isCorrect = q.isCorrect;

    const check = checkAnswerAgainstKey_(q.studentAnswer, keyDetails[n]);
    if (check === 'match' && pointsEarned < pointsPossible) {
      pointsEarned = pointsPossible;
      isCorrect = true;
      feedback = (feedback + ' (Answer-key check: the answer matches the key, so full credit.)').trim();
    } else if (check === 'mismatch' && keyDetails[n].type === 'multiple_choice' && pointsEarned > 0) {
      pointsEarned = 0;
      isCorrect = false;
      feedback = (feedback + ' (Answer-key check: a different choice than the key, so no credit.)').trim();
    } else if (check === 'mismatch' && pointsEarned >= pointsPossible) {
      keyCheckWarnings.push(`Q${n} answer "${String(q.studentAnswer).slice(0, 20)}" differs from the key but got full credit`);
    }

    return { ...q, orderIndex: n, isCorrect: isCorrect, feedback: feedback, pointsEarned: round2(pointsEarned), pointsPossible: pointsPossible };
  });

  return {
    ...submission,
    questions: questions,
    missingQuestions: missingQuestions,
    reviewNotes: (Array.isArray(submission.reviewNotes) ? submission.reviewNotes : []).concat(keyCheckWarnings),
    totalScore: sum(questions.map(q => q.pointsEarned)),
    totalPossible: sum(questions.map(q => q.pointsPossible))
  };
}

/**
 * Lightweight helper to detect the Assignment Code from a PDF filename first,
 * avoiding an extra Claude Vision call whenever the filename already starts
 * with or contains the code (e.g. "ALG-701_Scan.pdf" or "M4821.pdf").
 *
 * @param {string} fileName - Name of the file in Google Drive
 * @returns {string|null} Detected short code or null
 */
function detectAssignmentCodeFromFileName(fileName) {
  if (!fileName) return null;
  const match = String(fileName).match(/(?<![A-Za-z0-9])([A-Z]{1,5}-?\d{3,5})(?![A-Za-z0-9])/i);
  return match ? match[1].toUpperCase() : null;
}
