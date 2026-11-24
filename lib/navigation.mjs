import fs from 'node:fs';
import { DEFAULT_BRAND, resolveBrand } from './brand.mjs';

const esc = (value) => String(value ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const BRAND_MARK = fs.readFileSync(new URL('../assets/ardai-mark.svg', import.meta.url), 'utf8').trim();

export const PAGE_HEADER_CSS = `
.page-head { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); align-items:center; gap:20px; margin-bottom:8px; }
.page-brand { display:flex; align-items:center; gap:14px; min-width:0; }
.page-head h1 { font-size:22px; margin:0; min-width:0; overflow-wrap:anywhere; }
.brand-logo { display:block; flex:none; width:56px; height:56px; }
.project-bar { grid-column:2; display:flex; flex-wrap:wrap; align-items:center; justify-content:center; gap:4px 8px; min-width:0; text-align:center; }
.project-bar select { max-width:100%; min-width:0; font:inherit; border:1px solid var(--line); border-radius:6px; padding:6px 8px; background:var(--card); color:var(--fg); }
.project-path { flex-basis:100%; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.help-button { grid-column:3; justify-self:end; display:inline-flex; flex:none; align-items:center; justify-content:center; width:56px; height:56px; border:2px solid var(--m-norm, var(--accent)); border-radius:50%; background:var(--card); color:var(--m-norm-text, var(--accent)); font-size:32px; font-weight:700; line-height:1; text-decoration:none; }
.help-button:hover { background:color-mix(in srgb, var(--m-norm, var(--accent)) 12%, var(--card)); }
.help-button:focus-visible { outline:3px solid var(--m-norm, var(--accent)); outline-offset:4px; }
.site-nav { display:flex; flex-wrap:wrap; gap:4px; margin:16px 0 24px; padding:6px; border:1px solid var(--line); border-radius:10px; background:var(--card); font:600 15px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif; }
.site-nav a { padding:9px 18px; min-height:42px; display:inline-flex; align-items:center; border-radius:6px; color:var(--muted); text-decoration:none; }
.site-nav a:hover { color:var(--fg); background:var(--bg); }
.site-nav a[aria-current=page] { background:color-mix(in srgb, var(--m-norm, var(--accent)) 14%, var(--card)); color:var(--m-norm-text, var(--accent)); box-shadow:inset 0 -2px var(--m-norm, var(--accent)); }
.sub-nav { display:flex; flex-wrap:wrap; gap:4px; margin:-12px 0 20px; font:600 14px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif; }
.sub-nav a { padding:6px 14px; border-radius:6px; color:var(--muted); text-decoration:none; border:1px solid var(--line); background:var(--card); }
.sub-nav a:hover { color:var(--fg); }
.sub-nav a[aria-current=page] { color:var(--m-norm-text, var(--accent)); border-color:var(--m-norm, var(--accent)); }
.site-nav a:focus-visible { outline:2px solid var(--m-norm, var(--accent)); outline-offset:2px; }
@media(max-width:800px) {
  .page-head { grid-template-columns:minmax(0,1fr) auto; gap:12px; }
  .page-brand { grid-column:1; grid-row:1; }
  .help-button { grid-column:2; grid-row:1; }
  .project-bar { grid-column:1 / -1; grid-row:2; }
}
@media(max-width:480px) { .site-nav a { flex:1; justify-content:center; padding:9px 10px; } }
`;

export function renderPageHeader({ token, active = 'control', brand: override = DEFAULT_BRAND, language = 'de', title,
  currentProject = null, projects = [] } = {}) {
  const brand = resolveBrand(override), en = language === 'en';
  const pages = [
    { id: 'control', path: './', label: en ? 'Control' : 'Steuerung' },
    { id: 'requirements', path: 'requirements', label: en ? 'Requirements' : 'Anforderungen' },
    // Chat gibt es nur mit erreichbarem Ollama: Der Server ersetzt die Marke durch den Reiter (oder lässt sie weg).
    { id: 'chat', path: 'chat', label: 'Chat', optional: true },
    { id: 'cloud', path: 'cloud', label: 'Cloud' },
    { id: 'settings', path: 'settings', label: en ? 'Settings' : 'Einstellungen' },
    { id: 'help', path: 'help', label: en ? 'Help' : 'Hilfe' },
  ];
  // Die Seite "Instanzen" gehört zu "Einstellungen": gleicher Hauptreiter, Unterpunkt darunter.
  const top = ['instances', 'agents', 'projects'].includes(active) ? 'settings' : active;
  const subPages = [
    { id: 'settings', path: 'settings', label: 'Ollama' },
    { id: 'projects', path: 'projects', label: en ? 'Projects' : 'Projekte' },
    { id: 'agents', path: 'agents', label: en ? 'Sign-in' : 'Anmeldung' },
    { id: 'instances', path: 'instances', label: en ? 'Instances' : 'Instanzen' },
  ];
  const query = `?t=${encodeURIComponent(token || '')}`;
  const helpLabel = en ? 'Help (opens in a new tab)' : 'Hilfe (öffnet in einem neuen Tab)';
  const project = currentProject ? `<div class="project-bar">${active === 'control'
    ? `<label for="project-select"><strong>${en ? 'Project' : 'Projekt'}</strong></label><select id="project-select" data-project-select aria-label="${en ? 'Select project' : 'Projekt auswählen'}">${(projects.length ? projects : [currentProject]).map((p) => `<option value="${esc(p.id)}"${p.id === currentProject.id ? ' selected' : ''}>${esc(p.name)}</option>`).join('')}</select>`
    : `<span>${en ? 'Project' : 'Projekt'}</span><strong>${esc(currentProject.name)}</strong>`}${currentProject.root ? `<span class="muted project-path" title="${esc(currentProject.root)}">${esc(currentProject.root)}</span>` : ''}</div>` : '';
  const heading = title || `${brand.name} – ${pages.find((p) => p.id === top)?.label || pages[0].label}`;
  return `<header class="page-head"><div class="page-brand">${BRAND_MARK}<h1>${esc(heading)}</h1></div>${project}<a class="help-button" href="help${esc(query)}" target="_blank" rel="noopener" aria-label="${helpLabel}" title="${helpLabel}"><span aria-hidden="true">?</span></a></header>
<nav class="site-nav" aria-label="${en ? 'Main navigation' : 'Hauptnavigation'}">${pages.map((p) => (p.optional && p.id !== top ? `<!--ardai-${p.id}-->` : `<a href="${p.path}${esc(query)}"${p.id === top ? ' aria-current="page"' : ''}>${p.label}</a>`)).join('')}<!--ardai-logout--></nav>${top === 'settings' ? `
<nav class="sub-nav" aria-label="${en ? 'Settings sections' : 'Bereiche der Einstellungen'}">${subPages.map((p) => `<a href="${p.path}${esc(query)}"${p.id === active ? ' aria-current="page"' : ''}>${p.label}</a>`).join('')}</nav>` : ''}`;
}
