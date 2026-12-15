import { useState, useEffect, useRef } from 'react';
import { supabase } from './lib/supabase';
import { Worksheet, Question, StylePreset } from './types/worksheet';
import { Header } from './components/Header';
import { WorksheetSettings } from './components/WorksheetSettings';
import { QuestionCard } from './components/QuestionCard';
import { WorksheetPreview } from './components/WorksheetPreview';
import { WorksheetPage } from './components/WorksheetPage';
import { ImportHub } from './components/ImportHub';
import { AIImportModal } from './components/AIImportModal';
import { WorksheetListModal } from './components/WorksheetListModal';
import { generateWorksheetPDF } from './utils/pdfGenerator';
import { saveWorksheetToDrive, DEFAULT_WORKSHEET_DRIVE_FOLDER_URL } from './utils/googleDrive';
import { MATH6_POD_FOLDER } from './utils/worksheetTheme';
import { Plus, Eye, Edit3, Sparkles, ArrowLeft } from 'lucide-react';

const INITIAL_WORKSHEET: Worksheet = {
  id: '',
  short_code: '',
  folder_name: MATH6_POD_FOLDER,
  title: 'Untitled Math Worksheet',
  subject: 'Mathematics',
  grade_level: '6th Grade',
  style_preset: 'spiral',
  total_pages: 1,
  columns: 2,
  spacing: 'balanced',
  track_standards: true,
  student_id_digits: 3,
  layout_config: {
    border_style: 'solid',
    header_style: 'clean',
    show_dot_grid: false,
    columns: 2,
    spacing: 'balanced',
    show_honor_pledge: false,
    track_standards: true,
  },
  questions: [], // Starts empty so the Import Hub leads!
};

export function App() {
  const [worksheet, setWorksheet] = useState<Worksheet>(INITIAL_WORKSHEET);
  const [viewMode, setViewMode] = useState<'import' | 'editor'>('import');
  const [activeTab, setActiveTab] = useState<'editor' | 'preview'>('editor');
  const [isSaving, setIsSaving] = useState(false);
  const [saveStatusText, setSaveStatusText] = useState('');
  const [saveStatusType, setSaveStatusType] = useState<'idle' | 'syncing' | 'success' | 'warning'>('idle');
  const saveStatusTimerRef = useRef<number | null>(null);
  const [isAIImportOpen, setIsAIImportOpen] = useState(false);
  const [isListModalOpen, setIsListModalOpen] = useState(false);
  const [printIsAnswerKey, setPrintIsAnswerKey] = useState<boolean>(false);
  const [batchPrintQueue, setBatchPrintQueue] = useState<{
    worksheets: Worksheet[];
    mode: 'student' | 'key' | 'both';
  } | null>(null);

  // Authentication & Google Drive OAuth session
  const [user, setUser] = useState<any | null>(null);
  const [session, setSession] = useState<any | null>(null);
  const [providerToken, setProviderToken] = useState<string | null>(() => {
    return localStorage.getItem('wm_google_provider_token');
  });
  const [driveFolderUrl, setDriveFolderUrl] = useState<string | null>(() => {
    return localStorage.getItem('wm_drive_folder_url') || DEFAULT_WORKSHEET_DRIVE_FOLDER_URL;
  });

  useEffect(() => {
    supabase.auth.getSession().then(({ data: { session: currentSession } }) => {
      setSession(currentSession);
      setUser(currentSession?.user ?? null);
      if (currentSession?.provider_token) {
        localStorage.setItem('wm_google_provider_token', currentSession.provider_token);
        setProviderToken(currentSession.provider_token);
      }
    });

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, newSession) => {
      setSession(newSession);
      setUser(newSession?.user ?? null);
      if (newSession?.provider_token) {
        localStorage.setItem('wm_google_provider_token', newSession.provider_token);
        setProviderToken(newSession.provider_token);
      }
      if (event === 'SIGNED_OUT') {
        localStorage.removeItem('wm_google_provider_token');
        setProviderToken(null);
      }
    });

    return () => subscription.unsubscribe();
  }, []);

  useEffect(() => {
    if (!worksheet.short_code) {
      const code = 'M' + Math.floor(1000 + Math.random() * 9000);
      setWorksheet((prev) => ({ ...prev, short_code: code }));
    }
  }, []);

  const handleSignInWithGoogle = async () => {
    try {
      const { error } = await supabase.auth.signInWithOAuth({
        provider: 'google',
        options: {
          redirectTo: window.location.origin + window.location.pathname,
          scopes: 'https://www.googleapis.com/auth/drive.file',
          queryParams: {
            access_type: 'offline',
            prompt: 'consent',
          },
        },
      });
      if (error) throw error;
    } catch (err: any) {
      alert('Google Sign-in failed: ' + err.message);
    }
  };

  const handleSignOut = async () => {
    await supabase.auth.signOut();
    localStorage.removeItem('wm_google_provider_token');
    setProviderToken(null);
    setUser(null);
    setSession(null);
  };

  const handleUpdateWorksheet = (updated: Partial<Worksheet>) => {
    setWorksheet((prev) => ({ ...prev, ...updated }));
  };

  const handleAddQuestion = () => {
    const nextIndex = worksheet.questions.length + 1;
    const newQuestion: Question = {
      id: crypto.randomUUID(),
      order_index: nextIndex,
      page_number: 1,
      prompt: '',
      question_type: 'numeric',
      options: [],
      correct_answer: '',
      acceptable_alternatives: [],
      points: 1,
      rubric_notes: '',
    };
    setWorksheet((prev) => ({
      ...prev,
      questions: [...prev.questions, newQuestion],
    }));
  };

  const handleUpdateQuestion = (qId: string, updated: Partial<Question>) => {
    setWorksheet((prev) => ({
      ...prev,
      questions: prev.questions.map((q) => (q.id === qId ? { ...q, ...updated } : q)),
    }));
  };

  const handleDeleteQuestion = (qId: string) => {
    setWorksheet((prev) => {
      const filtered = prev.questions.filter((q) => q.id !== qId);
      const reindexed = filtered.map((q, idx) => ({ ...q, order_index: idx + 1 }));
      return { ...prev, questions: reindexed };
    });
  };

  const handleDuplicateQuestion = (qId: string) => {
    const target = worksheet.questions.find((q) => q.id === qId);
    if (!target) return;
    const duplicate: Question = {
      ...target,
      id: crypto.randomUUID(),
      order_index: worksheet.questions.length + 1,
    };
    setWorksheet((prev) => ({
      ...prev,
      questions: [...prev.questions, duplicate],
    }));
  };

  const handleMoveQuestion = (index: number, direction: 'up' | 'down') => {
    const targetIndex = direction === 'up' ? index - 1 : index + 1;
    if (targetIndex < 0 || targetIndex >= worksheet.questions.length) return;

    const list = [...worksheet.questions];
    const temp = list[index];
    list[index] = list[targetIndex];
    list[targetIndex] = temp;

    const reindexed = list.map((q, idx) => ({ ...q, order_index: idx + 1 }));
    setWorksheet((prev) => ({ ...prev, questions: reindexed }));
  };

  // When questions are imported from the leading ImportHub (unsaved fallback path)
  const handleHubImport = (
    imported: Question[],
    metadata?: { title?: string; stylePreset?: StylePreset; totalPages?: 1 | 2; folderName?: string }
  ) => {
    setWorksheet((prev) => {
      const { drive_student_file_id: _s, drive_key_file_id: _k, ...cleanLayout } =
        prev.layout_config || {};
      return {
        ...prev,
        id: '',
        short_code: `M${Math.floor(1000 + Math.random() * 9000)}`,
        title: metadata?.title || 'Untitled Math Worksheet',
        style_preset: metadata?.stylePreset || prev.style_preset,
        folder_name: metadata?.folderName || prev.folder_name,
        total_pages: metadata?.totalPages || (imported.length > 6 ? 2 : 1),
        layout_config: {
          ...INITIAL_WORKSHEET.layout_config,
          ...cleanLayout,
        },
        questions: imported,
      };
    });
    setViewMode('editor');
  };

  const handleModalImport = (imported: Question[]) => {
    setWorksheet((prev) => {
      const startIndex = prev.questions.length;
      const reindexed = imported.map((q, idx) => ({
        ...q,
        order_index: startIndex + idx + 1,
      }));
      return {
        ...prev,
        questions: [...prev.questions, ...reindexed],
      };
    });
  };

  const updateSaveStatus = (
    type: 'idle' | 'syncing' | 'success' | 'warning',
    text: string,
    autoClearMs?: number
  ) => {
    if (saveStatusTimerRef.current) {
      window.clearTimeout(saveStatusTimerRef.current);
      saveStatusTimerRef.current = null;
    }
    setSaveStatusType(type);
    setSaveStatusText(text);
    if (autoClearMs) {
      saveStatusTimerRef.current = window.setTimeout(() => {
        setSaveStatusType('idle');
        setSaveStatusText('');
        saveStatusTimerRef.current = null;
      }, autoClearMs);
    }
  };

  const handleSaveToSupabase = async () => {
    if (viewMode !== 'editor') return;
    setIsSaving(true);
    updateSaveStatus('idle', '');
    try {
      let wsId = worksheet.id;
      if (!wsId) {
        const { data: existing } = await supabase
          .from('worksheets')
          .select('id')
          .eq('short_code', worksheet.short_code)
          .maybeSingle();

        if (existing) {
          wsId = existing.id;
        }
      }

      const targetFolder = (worksheet.folder_name || '').trim() || MATH6_POD_FOLDER;

      const wsPayload = {
        short_code: worksheet.short_code,
        title: worksheet.title,
        subject: worksheet.subject,
        grade_level: worksheet.grade_level,
        folder_name: targetFolder,
        teacher_id: user?.id || null,
        style_preset: worksheet.style_preset,
        total_pages: worksheet.total_pages,
        columns: worksheet.columns || 2,
        track_standards: worksheet.track_standards !== false,
        student_id_digits: worksheet.student_id_digits,
        layout_config: {
          ...worksheet.layout_config,
          columns: worksheet.columns || 2,
          spacing: worksheet.spacing || 'balanced',
          track_standards: worksheet.track_standards !== false,
        },
        updated_at: new Date().toISOString(),
      };

      let savedId = wsId;
      if (wsId) {
        const { error } = await supabase.from('worksheets').update(wsPayload).eq('id', wsId);
        if (error) throw error;
      } else {
        const { data, error } = await supabase
          .from('worksheets')
          .insert(wsPayload)
          .select('id')
          .single();
        if (error) throw error;
        savedId = data.id;
      }

      setWorksheet((prev) => ({ ...prev, id: savedId, folder_name: targetFolder }));

      if (savedId) {
        await supabase.from('questions').delete().eq('worksheet_id', savedId);

        const qPayload = worksheet.questions.map((q, idx) => {
          const bbox = { ...(q.bounding_box || {}) };
          const cleanExp = (q.explanation || '').trim();
          if (cleanExp) {
            bbox.explanation = cleanExp;
          } else {
            delete bbox.explanation;
          }
          return {
            worksheet_id: savedId,
            order_index: idx + 1,
            page_number: q.page_number || 1,
            prompt: q.prompt,
            diagram_url: q.diagram_url || null,
            question_type: q.question_type,
            options: q.options || [],
            correct_answer: q.correct_answer,
            acceptable_alternatives: q.acceptable_alternatives || [],
            points: q.points || 1,
            rubric_notes: q.rubric_notes || '',
            standard: q.standard || null,
            bounding_box: bbox,
          };
        });

        const { error: qError } = await supabase.from('questions').insert(qPayload);
        if (qError) throw qError;
      }

      // Immediately release UI Save button — Supabase save is complete!
      setIsSaving(false);
      updateSaveStatus(
        'syncing',
        `Saved to Library! Uploading Student + Answer Key PDFs to "${targetFolder}" in Google Drive...`
      );

      // Non-blocking background sync to Google Drive via permanent Apps Script Bridge
      const activeDriveToken = session?.provider_token || providerToken;
      const wsSnapshot: Worksheet = {
        ...worksheet,
        id: savedId || worksheet.id,
        folder_name: targetFolder,
      };
      (async () => {
        try {
          const studentDoc = await generateWorksheetPDF(wsSnapshot, { isAnswerKey: false });
          const keyDoc = await generateWorksheetPDF(wsSnapshot, { isAnswerKey: true });
          const studentBlob = studentDoc.output('blob');
          const keyBlob = keyDoc.output('blob');
          const baseName = `${wsSnapshot.short_code}_${wsSnapshot.title.replace(/[^a-zA-Z0-9]/g, '_')}`;

          const driveRes = await saveWorksheetToDrive(
            activeDriveToken,
            targetFolder,
            studentBlob,
            keyBlob,
            baseName,
            {
              studentFileId: wsSnapshot.layout_config?.drive_student_file_id,
              keyFileId: wsSnapshot.layout_config?.drive_key_file_id,
            }
          );
          if (driveRes.folderUrl) {
            setDriveFolderUrl(driveRes.folderUrl);
            localStorage.setItem('wm_drive_folder_url', driveRes.folderUrl);
          }
          if (savedId && (driveRes.studentFileId || driveRes.keyFileId)) {
            const updatedLayout = {
              ...wsSnapshot.layout_config,
              columns: wsSnapshot.columns,
              spacing: wsSnapshot.spacing,
              track_standards: wsSnapshot.track_standards !== false,
              drive_student_file_id: driveRes.studentFileId || wsSnapshot.layout_config?.drive_student_file_id,
              drive_key_file_id: driveRes.keyFileId || wsSnapshot.layout_config?.drive_key_file_id,
            };
            await supabase
              .from('worksheets')
              .update({ layout_config: updatedLayout })
              .eq('id', savedId);
            setWorksheet((prev) =>
              prev.id === savedId ? { ...prev, layout_config: updatedLayout } : prev
            );
          }
          updateSaveStatus(
            'success',
            `Saved to "${targetFolder}" (Library + Google Drive)`,
            8000
          );
        } catch (driveErr: any) {
          console.warn('Google Drive background sync warning:', driveErr);
          if (driveErr?.message === 'DRIVE_AUTH_EXPIRED') {
            localStorage.removeItem('wm_google_provider_token');
            setProviderToken(null);
          }
          updateSaveStatus(
            'warning',
            `Saved to Library, but Google Drive sync failed: ${driveErr?.message || 'Unknown error'}`,
            12000
          );
        }
      })();
    } catch (err: any) {
      console.error(err);
      alert('Save failed: ' + err.message);
      setIsSaving(false);
    }
  };

  /**
   * Opens the print dialog once the math fonts are in memory.
   *
   * The printable pages are hidden on screen, so the browser has not fetched
   * the KaTeX fonts unless a preview already drew some math (the editor does,
   * the main page does not). KaTeX text stays invisible until its font
   * arrives, so printing straight away leaves every number blank.
   */
  const printWhenReady = async (renderDelayMs: number) => {
    const rendered = new Promise((r) => setTimeout(r, renderDelayMs));
    const mathFonts = Array.from(document.fonts).filter((f) => f.family.includes('KaTeX'));
    const loaded = Promise.allSettled(mathFonts.map((f) => f.load()));
    // Never hold the print dialog back for long if a font request stalls
    const giveUp = new Promise((r) => setTimeout(r, 5000));
    await rendered;
    await Promise.race([loaded, giveUp]);
    window.print();
  };

  const handlePrint = (isKey: boolean) => {
    setBatchPrintQueue(null);
    setPrintIsAnswerKey(isKey);
    printWhenReady(150);
  };

  const handleBatchPrint = (
    worksheetsToPrint: Worksheet[],
    mode: 'student' | 'key' | 'both'
  ) => {
    setBatchPrintQueue({ worksheets: worksheetsToPrint, mode });
    // Allow 400ms for all QR codes across all batch pages to render before opening browser print dialog
    printWhenReady(450);
  };

  const handleDownloadStudentPDF = async () => {
    try {
      const doc = await generateWorksheetPDF(worksheet, { isAnswerKey: false });
      const filename = `${worksheet.short_code}_${worksheet.title.replace(/[^a-zA-Z0-9]/g, '_')}_Student.pdf`;
      doc.save(filename);
    } catch (err: any) {
      alert('PDF download error: ' + err.message);
    }
  };

  const handleDownloadKeyPDF = async () => {
    try {
      const doc = await generateWorksheetPDF(worksheet, { isAnswerKey: true });
      const filename = `${worksheet.short_code}_${worksheet.title.replace(/[^a-zA-Z0-9]/g, '_')}_AnswerKey.pdf`;
      doc.save(filename);
    } catch (err: any) {
      alert('PDF download error: ' + err.message);
    }
  };

  const handleNewWorksheet = () => {
    const code = 'M' + Math.floor(1000 + Math.random() * 9000);
    setWorksheet({
      ...INITIAL_WORKSHEET,
      id: '',
      short_code: code,
      title: 'Untitled Math Worksheet',
      questions: [],
    });
    setViewMode('import'); // Return to the high-conversion import hub
  };

  const totalPages = worksheet.total_pages || 1;
  const effectiveDriveToken = session?.provider_token || providerToken;

  return (
    <div className="min-h-screen flex flex-col bg-slate-100 text-slate-800">
      {/* App Header */}
      <Header
        onNew={handleNewWorksheet}
        onOpenList={() => setIsListModalOpen(true)}
        onOpenAIImport={() => setIsAIImportOpen(true)}
        onSave={handleSaveToSupabase}
        onPrintStudent={() => handlePrint(false)}
        onPrintKey={() => handlePrint(true)}
        onDownloadStudentPDF={handleDownloadStudentPDF}
        onDownloadKeyPDF={handleDownloadKeyPDF}
        isSaving={isSaving}
        saveStatusText={saveStatusText}
        saveStatusType={saveStatusType}
        showEditorActions={viewMode === 'editor'}
        user={user}
        hasDriveToken={Boolean(effectiveDriveToken)}
        driveFolderUrl={driveFolderUrl}
        onSignInWithGoogle={handleSignInWithGoogle}
        onSignOut={handleSignOut}
      />

      {/* VIEW MODE 1: THE LEADING IMPORT & CONVERSION HUB */}
      {viewMode === 'import' ? (
        <main className="no-print flex-1 flex items-center justify-center">
          <ImportHub
            onImportQuestions={handleHubImport}
            onSelectSavedWorksheet={(ws) => {
              setWorksheet(ws);
              setViewMode('editor');
            }}
            onBatchPrint={handleBatchPrint}
            onOpenBlank={() => setViewMode('editor')}
            onOpenSavedList={() => setIsListModalOpen(true)}
            teacherId={user?.id}
            isSignedIn={Boolean(user)}
            providerToken={effectiveDriveToken}
            onReconnectDrive={handleSignInWithGoogle}
            onNotifyStatus={updateSaveStatus}
            onDriveFolderSaved={(url) => {
              setDriveFolderUrl(url);
              localStorage.setItem('wm_drive_folder_url', url);
            }}
            onDriveTokenExpired={() => {
              localStorage.removeItem('wm_google_provider_token');
              setProviderToken(null);
            }}
          />
        </main>
      ) : (
        /* VIEW MODE 2: THE RICH QUESTION EDITOR & LIVE PRINT PREVIEW */
        <main className="no-print flex-1 max-w-7xl mx-auto w-full px-4 sm:px-6 lg:px-8 py-6 space-y-6">
          {/* Back to Import Hub & Switch bar */}
          <div className="flex items-center justify-between">
            <button
              type="button"
              onClick={() => setViewMode('import')}
              className="flex items-center space-x-1.5 text-xs font-semibold text-slate-600 hover:text-blue-600 transition"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Back to Import Hub</span>
            </button>
            <div className="flex items-center space-x-2">
              <button
                type="button"
                onClick={() => setIsAIImportOpen(true)}
                className="px-3 py-1.5 text-xs font-bold text-purple-700 bg-purple-50 hover:bg-purple-100 border border-purple-200 rounded-lg flex items-center space-x-1.5 shadow-xs transition"
              >
                <Sparkles className="w-3.5 h-3.5 text-purple-600" />
                <span>+ Paste More Questions</span>
              </button>
            </div>
          </div>

          {/* Worksheet Metadata & Style Preset Bar */}
          <WorksheetSettings worksheet={worksheet} onChange={handleUpdateWorksheet} />

          {/* Mobile View Toggle Bar (Editor vs Print Preview) */}
          <div className="lg:hidden flex bg-white p-1 rounded-xl border border-slate-200 shadow-xs">
            <button
              type="button"
              onClick={() => setActiveTab('editor')}
              className={`flex-1 py-2 text-xs font-bold rounded-lg flex items-center justify-center space-x-1.5 transition ${
                activeTab === 'editor' ? 'bg-blue-600 text-white' : 'text-slate-600'
              }`}
            >
              <Edit3 className="w-3.5 h-3.5" />
              <span>Question Editor</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('preview')}
              className={`flex-1 py-2 text-xs font-bold rounded-lg flex items-center justify-center space-x-1.5 transition ${
                activeTab === 'preview' ? 'bg-blue-600 text-white' : 'text-slate-600'
              }`}
            >
              <Eye className="w-3.5 h-3.5" />
              <span>Live Sheet Preview</span>
            </button>
          </div>

          {/* Split Grid View (Editor Left, Live Preview Right) */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            {/* LEFT: Question Cards Editor */}
            <div
              className={`lg:col-span-6 xl:col-span-7 space-y-4 ${
                activeTab === 'editor' ? 'block' : 'hidden lg:block'
              }`}
            >
              <div className="flex items-center justify-between">
                <h3 className="font-bold text-sm text-slate-900 uppercase tracking-wider flex items-center space-x-2">
                  <span>Questions ({worksheet.questions.length})</span>
                  <span className="text-xs font-normal text-slate-500">
                    Total Points: {worksheet.questions.reduce((sum, q) => sum + (q.points || 1), 0)}
                  </span>
                </h3>

                <button
                  type="button"
                  onClick={handleAddQuestion}
                  className="px-2.5 py-1 text-xs font-semibold text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-lg flex items-center space-x-1 transition"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Add 1 Problem</span>
                </button>
              </div>

              {/* Question Cards List */}
              <div className="space-y-4">
                {worksheet.questions.length === 0 ? (
                  <div className="p-8 text-center bg-white rounded-xl border border-slate-200 space-y-3">
                    <p className="text-slate-500 text-sm">No questions in this worksheet yet.</p>
                    <button
                      type="button"
                      onClick={() => setViewMode('import')}
                      className="px-4 py-2 bg-blue-600 text-white text-xs font-bold rounded-lg shadow-sm"
                    >
                      Paste Questions from AI or Document
                    </button>
                  </div>
                ) : (
                  worksheet.questions.map((question, index) => (
                    <QuestionCard
                      key={question.id}
                      question={question}
                      index={index}
                      totalQuestions={worksheet.questions.length}
                      totalPages={worksheet.total_pages || 1}
                      stylePreset={worksheet.style_preset}
                      trackStandards={worksheet.track_standards !== false}
                      onUpdate={(updated) => handleUpdateQuestion(question.id, updated)}
                      onDelete={() => handleDeleteQuestion(question.id)}
                      onDuplicate={() => handleDuplicateQuestion(question.id)}
                      onMoveUp={() => handleMoveQuestion(index, 'up')}
                      onMoveDown={() => handleMoveQuestion(index, 'down')}
                    />
                  ))
                )}

                {worksheet.questions.length > 0 && (
                  <button
                    type="button"
                    onClick={handleAddQuestion}
                    className="w-full py-4 border-2 border-dashed border-slate-300 hover:border-blue-400 bg-white hover:bg-blue-50/30 rounded-xl text-slate-600 hover:text-blue-700 font-bold text-sm flex items-center justify-center space-x-2 transition shadow-xs"
                  >
                    <Plus className="w-4 h-4" />
                    <span>Add Another Math Problem</span>
                  </button>
                )}
              </div>
            </div>

            {/* RIGHT: Live WYSIWYG Print Preview */}
            <div
              className={`lg:col-span-6 xl:col-span-5 sticky top-20 ${
                activeTab === 'preview' ? 'block' : 'hidden lg:block'
              }`}
            >
              <WorksheetPreview
                worksheet={worksheet}
                onPrint={handlePrint}
                onDownloadPDF={(isKey) =>
                  isKey ? handleDownloadKeyPDF() : handleDownloadStudentPDF()
                }
              />
            </div>
          </div>
        </main>
      )}

      {/* DEDICATED PRINTABLE CONTAINER (Only visible during print) */}
      <div className="printable-area hidden print:block">
        {batchPrintQueue && batchPrintQueue.worksheets.length > 0 ? (
          batchPrintQueue.worksheets.map((ws) => {
            const pages = ws.total_pages || 1;
            const elements: JSX.Element[] = [];

            if (batchPrintQueue.mode === 'student' || batchPrintQueue.mode === 'both') {
              for (let p = 1; p <= pages; p++) {
                elements.push(
                  <WorksheetPage
                    key={`${ws.id}-student-p${p}`}
                    worksheet={ws}
                    pageNum={p}
                    isAnswerKey={false}
                  />
                );
              }
            }

            if (batchPrintQueue.mode === 'key' || batchPrintQueue.mode === 'both') {
              for (let p = 1; p <= pages; p++) {
                elements.push(
                  <WorksheetPage
                    key={`${ws.id}-key-p${p}`}
                    worksheet={ws}
                    pageNum={p}
                    isAnswerKey={true}
                  />
                );
              }
            }

            return elements;
          })
        ) : (
          Array.from({ length: totalPages }).map((_, idx) => (
            <WorksheetPage
              key={idx + 1}
              worksheet={worksheet}
              pageNum={idx + 1}
              isAnswerKey={printIsAnswerKey}
            />
          ))
        )}
      </div>

      {/* Modals */}
      <AIImportModal
        isOpen={isAIImportOpen}
        onClose={() => setIsAIImportOpen(false)}
        onImportQuestions={handleModalImport}
      />

      <WorksheetListModal
        isOpen={isListModalOpen}
        onClose={() => setIsListModalOpen(false)}
        teacherId={user?.id}
        providerToken={effectiveDriveToken}
        onDriveTokenExpired={() => {
          localStorage.removeItem('wm_google_provider_token');
          setProviderToken(null);
        }}
        onSelectWorksheet={(ws) => {
          setBatchPrintQueue(null);
          setWorksheet(ws);
          setViewMode('editor');
        }}
        onWorksheetFolderMoved={(wsId, newFolder) => {
          setWorksheet((prev) => (prev.id === wsId ? { ...prev, folder_name: newFolder } : prev));
        }}
        onBatchPrint={handleBatchPrint}
        onNew={handleNewWorksheet}
      />
    </div>
  );
}
