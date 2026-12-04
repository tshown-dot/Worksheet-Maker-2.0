import { supabase } from '../lib/supabase';
import { trashWorksheetInDrive } from './googleDrive';

export interface DeletableWorksheet {
  id: string;
  short_code: string;
  title?: string;
  layout_config?: { drive_student_file_id?: string; drive_key_file_id?: string } | null;
}

export interface DeleteWorksheetsResult {
  /** Worksheets confirmed removed from the database. */
  deletedIds: string[];
  /** Titles (or codes) whose Google Drive PDFs could not be moved to Trash. */
  driveFailures: string[];
}

/**
 * Deletes worksheets (and their answer keys) from Supabase, then moves their
 * Google Drive PDFs to Trash. Throws if the database refused the delete; a
 * Drive problem is reported in the result instead, since the worksheet itself
 * is already gone by then.
 */
export async function deleteWorksheets(
  targets: DeletableWorksheet[],
  providerToken?: string | null
): Promise<DeleteWorksheetsResult> {
  const ids = targets.map((t) => t.id);
  if (ids.length === 0) return { deletedIds: [], driveFailures: [] };

  const { error: qError } = await supabase.from('questions').delete().in('worksheet_id', ids);
  if (qError) throw qError;

  // Ask for the deleted rows back: the database's access rules reject a delete
  // by quietly removing nothing, which would otherwise look like success.
  const { data, error } = await supabase.from('worksheets').delete().in('id', ids).select('id');
  if (error) throw error;

  const deletedIds = (data || []).map((row: any) => row.id as string);
  if (deletedIds.length === 0) {
    throw new Error(
      'Nothing was deleted. Sign in with your teacher Google account (top right) and try again.'
    );
  }

  const deletedSet = new Set(deletedIds);
  const driveFailures: string[] = [];
  await Promise.all(
    targets
      .filter((t) => deletedSet.has(t.id))
      .map(async (t) => {
        try {
          await trashWorksheetInDrive(
            providerToken,
            t.short_code,
            t.layout_config?.drive_student_file_id,
            t.layout_config?.drive_key_file_id
          );
        } catch (driveErr) {
          console.warn('Could not trash worksheet in Drive:', driveErr);
          driveFailures.push(t.title || t.short_code);
        }
      })
  );

  return { deletedIds, driveFailures };
}

/** One-line warning for the teacher when some Drive PDFs were left behind. */
export function describeDriveFailures(driveFailures: string[]): string | null {
  if (driveFailures.length === 0) return null;
  return (
    `Deleted from Worksheet Maker, but the Google Drive PDFs for ${driveFailures.join(', ')} ` +
    'could not be moved to Trash. Delete them in your Drive folder by hand.'
  );
}
