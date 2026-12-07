/** Shared pieces of the simulator: run state, per-participant logs, UI strings and the clip map. */
import fs from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";
import manifest from "@data/media-manifest.json";
import { makeT } from "@/lib/strings";
import type { Persona } from "../personas";

export const SIM_DIR = path.resolve("simulation");
/** Where a run keeps its state, logs and screenshots (SIM_WORK overrides it for a technical test run). */
export const WORK_DIR = process.env.SIM_WORK ? path.resolve(process.env.SIM_WORK) : SIM_DIR;
export const LOG_DIR = path.join(WORK_DIR, "logs");
export const SCREEN_DIR = path.join(WORK_DIR, "screens");
export const STATE_FILE = path.join(WORK_DIR, "state.json");
fs.mkdirSync(LOG_DIR, { recursive: true });
fs.mkdirSync(SCREEN_DIR, { recursive: true });

export const BASE_URL = process.env.SIM_BASE_URL ?? "http://localhost:3400";

export interface ParticipantRun {
  code: string;
  personaId: string;
  lang: "en" | "ur";
  session1Link: string;
  session2Link: string;
  s1: { status: "pending" | "running" | "done" | "failed"; startedAt?: string; endedAt?: string; attempts: number; notes: string[] };
  s2: { status: "pending" | "running" | "done" | "failed"; startedAt?: string; endedAt?: string; attempts: number; notes: string[]; tasks?: TaskLog[] };
}

export interface TaskLog {
  block: number;
  practice: boolean;
  startedAt: string;
  durationMs: number;
  questionnaireMs?: number;
  configs: string[];
  itemsFound: number;
  itemsRequired: number;
  spent: number;
  budget: number;
  errors: string[];
}

export interface RunState {
  createdAt: string;
  participants: ParticipantRun[];
  freeze?: { at: string; report: string; warnings: string[] };
  events: { at: string; what: string }[];
}

export function loadState(): RunState | null {
  return fs.existsSync(STATE_FILE) ? (JSON.parse(fs.readFileSync(STATE_FILE, "utf8")) as RunState) : null;
}

/** Writes atomically, so a crash never leaves a half-written state file. */
export function saveState(state: RunState) {
  const tmp = `${STATE_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 1));
  fs.renameSync(tmp, STATE_FILE);
}

export function loadPersonas(): Persona[] {
  return (JSON.parse(fs.readFileSync(path.join(SIM_DIR, "personas.json"), "utf8")) as { personas: Persona[] }).personas;
}

export class Log {
  private file: string;
  constructor(readonly code: string) {
    this.file = path.join(LOG_DIR, `${code}.log`);
  }
  info(msg: string, data?: Record<string, unknown>) {
    const line = `${new Date().toISOString()} ${msg}${data ? " " + JSON.stringify(data) : ""}`;
    fs.appendFileSync(this.file, line + "\n");
  }
}

export function globalLog(msg: string) {
  const line = `${new Date().toISOString()} ${msg}`;
  fs.appendFileSync(path.join(LOG_DIR, "run.log"), line + "\n");
  console.log(line);
}

export async function screenshot(page: Page, code: string, label: string) {
  try {
    await page.screenshot({ path: path.join(SCREEN_DIR, `${code}-${label}.png`) });
  } catch {
    // a missed spot-check screenshot is not worth failing a session for
  }
}

export const tFor = (lang: "en" | "ur") => makeT(lang);

/** What a clip shows (its target configuration), from its hashed URL: what a viewer sees on screen. */
const clipConfigs = new Map(Object.entries((manifest as { clips: Record<string, { configId: string }> }).clips).map(([k, v]) => [k, v.configId]));
export function clipConfig(src: string): string {
  const key = src.split("/").pop()!.replace(/\.mp4$/, "");
  const id = clipConfigs.get(key);
  if (!id) throw new Error(`Unknown clip ${src}`);
  return id;
}
