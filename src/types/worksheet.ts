export type QuestionType = 'numeric' | 'fraction' | 'expression' | 'multiple_choice' | 'multi_step';

export type StylePreset = 'spiral' | 'classwork' | 'pod' | 'quiz' | 'exit_ticket' | 'homework';

export type SpacingMode = 'compact' | 'balanced' | 'spacious';

export interface BoundingBox {
  work_box?: {
    x_mm: number;
    y_mm: number;
    w_mm: number;
    h_mm: number;
  };
  answer_box?: {
    x_mm: number;
    y_mm: number;
    w_mm: number;
    h_mm: number;
  };
  explanation?: string;
}

export interface QuestionOption {
  label: string; // 'A', 'B', 'C', 'D'
  text: string;
}

export interface Question {
  id: string;
  order_index: number;
  page_number: number;
  prompt: string;
  diagram_url?: string | null;
  question_type: QuestionType;
  options: QuestionOption[];
  correct_answer: string;
  acceptable_alternatives: string[];
  points: number;
  rubric_notes: string;
  explanation?: string;
  standard?: string;
  bounding_box?: BoundingBox;
}

export interface LayoutConfig {
  border_style: 'solid' | 'dashed' | 'double' | 'minimal';
  header_style: 'clean' | 'grey_pill' | 'dark_badge';
  show_dot_grid: boolean;
  columns: 1 | 2;
  spacing: SpacingMode;
  show_honor_pledge: boolean;
  track_standards?: boolean;
  drive_student_file_id?: string;
  drive_key_file_id?: string;
}

export interface Worksheet {
  id: string;
  short_code: string;
  teacher_id?: string | null;
  folder_name?: string;
  title: string;
  subject: string;
  grade_level: string;
  style_preset: StylePreset;
  total_pages: 1 | 2;
  columns: 1 | 2;
  spacing: SpacingMode;
  track_standards?: boolean;
  student_id_digits: number;
  layout_config: LayoutConfig;
  questions: Question[];
  created_at?: string;
  updated_at?: string;
}
