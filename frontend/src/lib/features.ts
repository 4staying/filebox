/**
 * Compile-time feature switches for dormant subsystems retained in-tree.
 *
 * AI Agents (Herdr TUI and herdr-core / hc integration, including the sidebar
 * entry, setup/introduction prompts, Settings toggle & backend selector, and
 * background attention monitoring) is disabled so users and the UI have zero
 * awareness of it. Underlying components, hooks, helpers, and unit tests are
 * intentionally kept intact for potential future reuse.
 */
export const AI_AGENTS_ENABLED = false;
