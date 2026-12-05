import type { DatabaseSync } from 'node:sqlite';
import {
  DEFAULT_RUN_DEFAULTS,
  normalizeRunConfiguration,
  normalizeRunDefaults,
  type RunConfiguration,
  type RunDateMeaning,
  type RunDefaults,
} from '../../config/runConfiguration.js';

const DEFAULTS_KEY = 'run_defaults';

/** A stored UTC time as the Indian date and time of day, the websites' own clock. */
export function indianDateTime(iso: string): { date: string; time: string } | null {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return null;
  const ist = new Date(ms + 5.5 * 3_600_000).toISOString();
  return { date: ist.slice(0, 10), time: ist.slice(11, 16) };
}

interface SettingsRow {
  value_json: string;
}

interface JobConfigRow {
  portal_id: string;
  search_date: string;
  date_meaning: string;
  closing_from: string | null;
  from_time: string | null;
  organisations_json: string | null;
  product_categories_json: string;
  keywords_json: string;
  excluded_keywords_json: string;
}

export class RunConfigurationRepository {
  constructor(private db: DatabaseSync) {}

  hasSavedDefaults(): boolean {
    return Boolean(
      this.db.prepare('SELECT 1 FROM app_settings WHERE key = ?').get(DEFAULTS_KEY)
    );
  }

  getDefaults(): RunDefaults {
    const row = this.db
      .prepare('SELECT value_json FROM app_settings WHERE key = ?')
      .get(DEFAULTS_KEY) as SettingsRow | undefined;
    if (!row) return structuredClone(DEFAULT_RUN_DEFAULTS);
    try {
      return normalizeRunDefaults(JSON.parse(row.value_json) as RunDefaults);
    } catch {
      return structuredClone(DEFAULT_RUN_DEFAULTS);
    }
  }

  saveDefaults(input: RunDefaults): RunDefaults {
    const defaults = normalizeRunDefaults(input);
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO app_settings (key, value_json, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`
      )
      .run(DEFAULTS_KEY, JSON.stringify(defaults), now);
    return defaults;
  }

  saveForJob(jobId: string, input: RunConfiguration): RunConfiguration {
    const config = normalizeRunConfiguration(input);
    this.db
      .prepare(
        `INSERT INTO job_run_configs
           (job_id, search_date, product_categories_json, keywords_json, excluded_keywords_json, created_at, portal_id, date_meaning, closing_from, from_time, organisations_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        jobId,
        config.searchDate,
        JSON.stringify(config.productCategories),
        JSON.stringify(config.keywords),
        JSON.stringify(config.excludedKeywords),
        new Date().toISOString(),
        config.portalId ?? 'tamil-nadu',
        config.dateMeaning ?? 'PUBLISHED',
        config.closingFrom ?? null,
        config.fromTime ?? null,
        config.organisations?.length ? JSON.stringify(config.organisations) : null
      );
    return config;
  }

  /** Remember the confirmed tender selection so an interrupted run can resume downloads. */
  saveSelection(jobId: string, tenderIds: string[]): void {
    this.db.prepare('UPDATE job_run_configs SET selected_tender_ids_json = ? WHERE job_id = ?')
      .run(JSON.stringify([...new Set(tenderIds)]), jobId);
  }

  /** The confirmed selection, or null when the operator has not confirmed one. */
  getSelection(jobId: string): string[] | null {
    const row = this.db.prepare('SELECT selected_tender_ids_json FROM job_run_configs WHERE job_id = ?')
      .get(jobId) as { selected_tender_ids_json: string | null } | undefined;
    if (!row?.selected_tender_ids_json) return null;
    try {
      const parsed = JSON.parse(row.selected_tender_ids_json) as unknown;
      return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : null;
    } catch {
      return null;
    }
  }

  getForJob(jobId: string): RunConfiguration | undefined {
    const row = this.db
      .prepare(
        `SELECT portal_id, search_date, date_meaning, closing_from, from_time, organisations_json, product_categories_json, keywords_json, excluded_keywords_json
         FROM job_run_configs WHERE job_id = ?`
      )
      .get(jobId) as JobConfigRow | undefined;
    if (!row) return undefined;
    return normalizeRunConfiguration({
      searchDate: row.search_date,
      dateMeaning: row.date_meaning as RunDateMeaning,
      closingFrom: row.closing_from ?? undefined,
      fromTime: row.from_time ?? undefined,
      organisations: row.organisations_json ? JSON.parse(row.organisations_json) as string[] : undefined,
      portalId: row.portal_id,
      productCategories: JSON.parse(row.product_categories_json) as string[],
      keywords: JSON.parse(row.keywords_json) as string[],
      excludedKeywords: JSON.parse(row.excluded_keywords_json) as string[],
    });
  }

  listRecentRunDates(portalId: string, limit = 5): string[] {
    const rows = this.db.prepare(
      `SELECT DISTINCT config.search_date
       FROM job_run_configs config
       WHERE config.portal_id = ?
       ORDER BY config.search_date DESC
       LIMIT ?`
    ).all(portalId, limit) as unknown as Array<{ search_date: string }>;
    return rows.map((row) => row.search_date);
  }

  /** Dates with a completed run for the portal; closing-date and published-date runs are counted apart. */
  listCompletedRunDates(portalId: string, meaning: RunDateMeaning = 'PUBLISHED'): string[] {
    const rows = this.db.prepare(
      `SELECT DISTINCT config.search_date
       FROM job_run_configs config
       JOIN jobs ON jobs.id = config.job_id
       WHERE config.portal_id = ? AND config.date_meaning = ? AND jobs.state = 'COMPLETE'
         -- Bids added from PDFs are not a search of their day.
         AND COALESCE(jobs.purpose, 'SEARCH') <> 'IMPORT'
         -- A published day searched during the day itself is searched only
         -- up to then (searchedUntil): the next search goes on from there.
         AND (config.date_meaning <> 'PUBLISHED' OR date(jobs.created_at, '+330 minutes') > config.search_date)`
    ).all(portalId, meaning) as unknown as Array<{ search_date: string }>;
    return rows.map((row) => row.search_date);
  }

  /**
   * How far a published day has been searched on a website: 'DAY' when a
   * finished search started after the day was over, the Indian time
   * ("HH:MM") the latest finished search started on the day itself, or null
   * when it was never searched to the end. A search at 10:04 saw nothing
   * published after 10:04 (owner, 27 Oct 2026), so the day is not done.
   */
  searchedUntil(portalId: string, searchDate: string): 'DAY' | string | null {
    const rows = this.db.prepare(
      `SELECT jobs.created_at AS started
       FROM job_run_configs config
       JOIN jobs ON jobs.id = config.job_id
       WHERE config.portal_id = ? AND config.date_meaning = 'PUBLISHED' AND config.search_date = ?
         AND jobs.state = 'COMPLETE' AND COALESCE(jobs.purpose, 'SEARCH') = 'SEARCH'`
    ).all(portalId, searchDate) as unknown as Array<{ started: string }>;
    let latest: string | null = null;
    for (const { started } of rows) {
      const ist = indianDateTime(started);
      if (!ist) continue;
      if (ist.date > searchDate) return 'DAY';
      if (ist.date === searchDate && (!latest || ist.time > latest)) latest = ist.time;
    }
    return latest;
  }

  deleteForJob(jobId: string): void {
    this.db.prepare('DELETE FROM job_run_configs WHERE job_id = ?').run(jobId);
  }
}
