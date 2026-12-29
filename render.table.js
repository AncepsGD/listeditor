import { state, escHtml, getVariantParentName } from './state.js';
import { getComparisonTargetIndex, isRankedVariant, showToast } from './logic.js?v=20261227-comparison-target';
import { setupRankingsInteraction, renderRankingsSummary } from './render.interactions.js';
import { thumbInlineHtml } from './render.utils.js';

const INTERNAL_FIELDS = new Set(['_id', 'pending', 'lowConfidence', 'confidence', 'lastEdited', 'customValues']);
const SAVED_RANKING_FILTERS_KEY = 'demonListRankingFilters';
const ANY_MISSING_FIELD = '__any_missing_field__';
let savedRankingFilters;
let selectedSavedRankingFilterId = '';

function formatFieldValue(value) {
  if (value === null) return 'null';
  if (typeof value === 'string') return value || '""';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

function getCardFields(level) {
  return Object.entries(level).filter(([key]) => !INTERNAL_FIELDS.has(key));
}

function getRankPositionColor(index, rankedCount) {
  const progress = rankedCount > 1 ? index / (rankedCount - 1) : 0;
  const hue = 330 * progress;
  return `hsl(${hue} 85% 62%)`;
}

function getVariantTargetName(level) {
  if (!isRankedVariant(level)) return '';

  return getVariantParentName(level);
}

function getFilterTokens(value) {
  const values = Array.isArray(value) ? value : typeof value === 'string' ? value.split(/[;,]/) : [];
  return values.map(item => String(item).trim()).filter(Boolean);
}

function isMissingValue(value) {
  if (value == null) return true;
  if (typeof value === 'string') return value.trim() === '';
  if (Array.isArray(value)) return value.length === 0;
  if (typeof value === 'object') return Object.keys(value).length === 0;
  return false;
}

function normalizeRankingFilters(filters) {
  const values = filters && typeof filters === 'object' ? filters : {};
  return {
    tag: typeof values.tag === 'string' ? values.tag : '',
    creator: typeof values.creator === 'string' ? values.creator : '',
    variant: ['base', 'variant'].includes(values.variant) ? values.variant : 'any',
    missing: typeof values.missing === 'string' ? values.missing : '',
  };
}

function getFilterableLevels() {
  const variants = state.rawLevels.filter(level => !level.pending && isRankedVariant(level));
  return [...state.rankedList, ...variants];
}

function getAvailableFilterValues(levels) {
  const tags = new Set();
  const creators = new Set();
  const fields = new Set();

  levels.forEach(level => {
    getFilterTokens(level.tags).forEach(tag => tags.add(tag));
    getFilterTokens(level.creators).forEach(creator => creators.add(creator));
    Object.keys(level).forEach(key => {
      if (!INTERNAL_FIELDS.has(key)) fields.add(key);
    });
  });

  return {
    tags: [...tags].sort((a, b) => a.localeCompare(b)),
    creators: [...creators].sort((a, b) => a.localeCompare(b)),
    fields: [...fields].sort((a, b) => a.localeCompare(b)),
  };
}

function readSavedRankingFilters() {
  if (savedRankingFilters) return savedRankingFilters;
  try {
    const stored = JSON.parse(localStorage.getItem(SAVED_RANKING_FILTERS_KEY) || '[]');
    savedRankingFilters = Array.isArray(stored)
      ? stored.filter(item =>
        item && typeof item.id === 'string' && typeof item.name === 'string' &&
        item.filters && typeof item.filters === 'object'
      )
      : [];
  } catch (error) {
    savedRankingFilters = [];
    showToast(`Could not load saved ranking filters: ${error.message}`, 'danger');
  }
  return savedRankingFilters;
}

function writeSavedRankingFilters() {
  try {
    localStorage.setItem(SAVED_RANKING_FILTERS_KEY, JSON.stringify(readSavedRankingFilters()));
    return true;
  } catch (error) {
    showToast(`Could not save ranking filters: ${error.message}`, 'danger');
    return false;
  }
}

function renderRankingFilterControls() {
  const container = document.getElementById('rankings-filter-panel');
  if (!container) return;

  state.rankingFilters = normalizeRankingFilters(state.rankingFilters);
  const { tags, creators, fields } = getAvailableFilterValues(getFilterableLevels());
  const tagSelect = document.getElementById('ranking-tag-filter');
  const creatorSelect = document.getElementById('ranking-creator-filter');
  const variantSelect = document.getElementById('ranking-variant-filter');
  const missingSelect = document.getElementById('ranking-missing-filter');

  const optionsHtml = (items, current, emptyValue, emptyLabel) => {
    const availableItems = items.slice();
    if (current && !availableItems.includes(current)) availableItems.push(current);
    return `<option value="${emptyValue}">${emptyLabel}</option>${availableItems.map(value =>
      `<option value="${escHtml(value)}">${escHtml(value)}</option>`
    ).join('')}`;
  };

  if (tagSelect) {
    tagSelect.innerHTML = optionsHtml(tags, state.rankingFilters.tag, '', 'All tags');
    tagSelect.value = state.rankingFilters.tag;
  }
  if (creatorSelect) {
    creatorSelect.innerHTML = optionsHtml(creators, state.rankingFilters.creator, '', 'All creators');
    creatorSelect.value = state.rankingFilters.creator;
  }
  if (variantSelect) variantSelect.value = state.rankingFilters.variant;
  if (missingSelect) {
    const missingOptions = [
      `<option value="">No missing-data filter</option>`,
      `<option value="${ANY_MISSING_FIELD}">Missing any field</option>`,
      ...fields.map(field => `<option value="${escHtml(field)}">Missing: ${escHtml(field)}</option>`),
    ];
    if (state.rankingFilters.missing && state.rankingFilters.missing !== ANY_MISSING_FIELD &&
      !fields.includes(state.rankingFilters.missing)) {
      missingOptions.push(`<option value="${escHtml(state.rankingFilters.missing)}">Missing: ${escHtml(state.rankingFilters.missing)} (not in list)</option>`);
    }
    missingSelect.innerHTML = missingOptions.join('');
    missingSelect.value = state.rankingFilters.missing;
  }

  const savedSelect = document.getElementById('ranking-saved-filter-select');
  const savedFilters = readSavedRankingFilters();
  if (savedSelect) {
    const selectedId = selectedSavedRankingFilterId || savedSelect.value;
    savedSelect.innerHTML = `<option value="">Saved filter sets</option>${savedFilters.map(item =>
      `<option value="${escHtml(item.id)}">${escHtml(item.name)}</option>`
    ).join('')}`;
    selectedSavedRankingFilterId = savedFilters.some(item => item.id === selectedId) ? selectedId : '';
    savedSelect.value = selectedSavedRankingFilterId;
  }
  const hasSavedSelection = !!selectedSavedRankingFilterId;
  const applyButton = document.getElementById('ranking-filter-apply-btn');
  const deleteButton = document.getElementById('ranking-filter-delete-btn');
  if (applyButton) applyButton.disabled = !hasSavedSelection;
  if (deleteButton) deleteButton.disabled = !hasSavedSelection;
}

function setupRankingFilterControls() {
  const container = document.getElementById('rankings-filter-panel');
  if (!container || container.dataset.initialized === 'true') return;
  container.dataset.initialized = 'true';

  container.addEventListener('change', event => {
    const { id, value } = event.target;
    if (id === 'ranking-tag-filter') state.rankingFilters.tag = value;
    else if (id === 'ranking-creator-filter') state.rankingFilters.creator = value;
    else if (id === 'ranking-variant-filter') state.rankingFilters.variant = value;
    else if (id === 'ranking-missing-filter') state.rankingFilters.missing = value;
    else if (id === 'ranking-saved-filter-select') {
      selectedSavedRankingFilterId = value;
      renderRankingFilterControls();
      return;
    } else {
      return;
    }
    renderRankings();
  });

  container.addEventListener('click', event => {
    const button = event.target.closest('[data-ranking-filter-action]');
    if (!button) return;

    const action = button.dataset.rankingFilterAction;
    if (action === 'save') {
      saveCurrentRankingFilters();
    } else if (action === 'apply') {
      applySelectedRankingFilters();
    } else if (action === 'delete') {
      deleteSelectedRankingFilters();
    }
  });

  document.getElementById('ranking-filter-name')?.addEventListener('keydown', event => {
    if (event.key === 'Enter') {
      event.preventDefault();
      saveCurrentRankingFilters();
    }
  });
}

function saveCurrentRankingFilters() {
  const nameInput = document.getElementById('ranking-filter-name');
  const name = nameInput?.value.trim();
  if (!name) {
    showToast('Enter a name for this filter set.', 'danger');
    nameInput?.focus();
    return;
  }

  const filters = readSavedRankingFilters();
  const existing = filters.find(item => item.name.toLowerCase() === name.toLowerCase());
  const entry = {
    id: existing?.id ?? `ranking-filter-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    name,
    search: String(document.getElementById('filter-input')?.value ?? state.rankingFilter ?? ''),
    filters: normalizeRankingFilters(state.rankingFilters),
  };
  if (existing) {
    filters[filters.indexOf(existing)] = entry;
  } else {
    filters.push(entry);
  }
  selectedSavedRankingFilterId = entry.id;
  if (writeSavedRankingFilters()) {
    renderRankingFilterControls();
    showToast(`Saved filter set "${name}".`);
  }
}

function applySelectedRankingFilters() {
  const entry = readSavedRankingFilters().find(item => item.id === selectedSavedRankingFilterId);
  if (!entry) {
    showToast('Choose a saved filter set first.', 'danger');
    return;
  }
  state.rankingFilters = normalizeRankingFilters(entry.filters);
  state.rankingFilter = typeof entry.search === 'string' ? entry.search.toLowerCase() : '';
  const searchInput = document.getElementById('filter-input');
  if (searchInput) searchInput.value = state.rankingFilter;
  renderRankingFilterControls();
  renderRankings();
}

function deleteSelectedRankingFilters() {
  const filters = readSavedRankingFilters();
  const index = filters.findIndex(item => item.id === selectedSavedRankingFilterId);
  if (index === -1) return;
  filters.splice(index, 1);
  selectedSavedRankingFilterId = '';
  if (writeSavedRankingFilters()) {
    renderRankingFilterControls();
    showToast('Deleted saved filter set.', 'gold');
  }
}

function matchesRankingFilters(level, isVariant, textFilter, fieldKeys) {
  const filters = normalizeRankingFilters(state.rankingFilters);
  if (filters.variant === 'base' && isVariant) return false;
  if (filters.variant === 'variant' && !isVariant) return false;

  if (filters.tag && !getFilterTokens(level.tags)
    .some(tag => tag.toLowerCase() === filters.tag.toLowerCase())) return false;
  if (filters.creator && !getFilterTokens(level.creators)
    .some(creator => creator.toLowerCase() === filters.creator.toLowerCase())) return false;

  if (filters.missing === ANY_MISSING_FIELD) {
    if (!fieldKeys.some(key => isMissingValue(level[key]))) return false;
  } else if (filters.missing &&
    (!fieldKeys.includes(filters.missing) || !isMissingValue(level[filters.missing]))) {
    return false;
  }

  if (textFilter && !JSON.stringify(getCardFields(level)).toLowerCase().includes(textFilter)) return false;
  return true;
}

function renderRankCard(level, idx, displayRank, options = {}) {
  const {
    variant = false,
    contextOnly = false,
    matches = true,
    children = '',
    detailOpenById,
    mid,
    lo,
    hi,
    ordinaryRankedCount,
    logicalIndex,
  } = options;
  const fields = getCardFields(level);
  const fieldList = fields.map(([key, value]) => `
        <div class="rank-list-field">
          <dt>${escHtml(key)}</dt>
          <dd>${escHtml(formatFieldValue(value))}</dd>
        </div>`).join('');
  const contradiction = state.contradictions.some(
    item => item.harder?._id === level._id || item.easier?._id === level._id
  );
  const classes = [
    'rank-list-card',
    variant ? 'rank-list-variant' : '',
    contextOnly ? 'rank-filter-context' : '',
    !variant && logicalIndex === mid ? 'rank-mid' : (!variant && lo !== -1 && logicalIndex >= lo && logicalIndex < hi ? 'rank-in-range' : ''),
    contradiction ? 'row-contradiction' : '',
  ].filter(Boolean).join(' ');
  const thumbnail = state.settings.showRankingThumbnails !== false ? thumbInlineHtml(level) : '';
  const draggable = !variant && !state.insertionSession && state.settings.enableDragDrop;
  const detailsOpen = detailOpenById.has(level._id)
    ? detailOpenById.get(level._id)
    : state.settings.expandRankingDetails === true;
  const positionColor = variant ? '' : getRankPositionColor(displayRank - 1, ordinaryRankedCount);
  const position = variant
    ? '<span class="rank-list-variant-label">Variant</span>'
    : `<span class="rank-list-position" style="--rank-position-color:${positionColor}">${displayRank}</span>`;
  const actions = contextOnly
    ? '<span class="rank-filter-context-label">Parent context</span>'
    : `<div class="rank-list-actions">
            <button class="btn btn-xs" type="button" data-action="edit" data-id="${escHtml(level._id)}">Edit</button>
            <button class="btn btn-xs" type="button" data-action="duplicate" data-id="${escHtml(level._id)}">Duplicate</button>
            ${variant ? '' : `<button class="btn btn-xs" type="button" data-action="reeval" data-id="${escHtml(level._id)}">Re-rank</button>`}
            <button class="btn btn-xs btn-danger" type="button" data-action="delete" data-id="${escHtml(level._id)}">Delete</button>
          </div>`;
  const details = contextOnly ? '' : `
        <details class="rank-list-details"${detailsOpen ? ' open' : ''}>
          <summary>${fields.length} data field${fields.length === 1 ? '' : 's'}</summary>
          <dl>${fieldList || '<div class="rank-list-empty-fields">No editable data fields</div>'}</dl>
        </details>`;

  return `<article class="${classes}" data-idx="${idx}" data-id="${escHtml(level._id)}"${matches ? '' : ' hidden'}>
        <div class="rank-list-heading">
          ${position}
          <span class="rank-list-drag" draggable="${draggable}" title="${draggable ? 'Drag to reorder' : ''}" aria-label="Drag to reorder">${draggable ? '⠿' : ''}</span>
          ${thumbnail ? `<span class="rank-list-thumbnail thumb-wrap has-thumb">${thumbnail}</span>` : ''}
          <h4 title="${escHtml(level.name || 'Untitled')}">${escHtml(level.name || 'Untitled')}</h4>
          ${actions}
        </div>
        ${children}
        ${details}
      </article>`;
}

export function renderRankings() {
  const list = document.getElementById('rankings-body');
  if (!list) return;

  setupRankingFilterControls();
  renderRankingFilterControls();
  const detailOpenById = state.resetRankingDetailsToDefault
    ? new Map()
    : new Map(
        Array.from(list.querySelectorAll('.rank-list-card')).map(card => [
          card.dataset.id,
          card.querySelector('.rank-list-details')?.open,
        ])
      );
  state.resetRankingDetailsToDefault = false;
  const filter = String(state.rankingFilter ?? '').trim().toLowerCase();
  const rankingFilters = normalizeRankingFilters(state.rankingFilters);
  const fieldKeys = getAvailableFilterValues(getFilterableLevels()).fields;
  const mid = state.insertionSession ? getComparisonTargetIndex() : -1;
  const lo = state.insertionSession?.lo ?? -1;
  const hi = state.insertionSession?.hi ?? -1;

  const ordinaryEntries = state.rankedList.map((level, idx) => ({ level, idx }));
  const rankedVariantEntries = state.rawLevels
    .map((level, rawIndex) => ({ level, rawIndex }))
    .filter(({ level }) => !level.pending && isRankedVariant(level))
    .sort((a, b) => {
      const aRank = Number.isFinite(a.level.rank) ? a.level.rank : Number.POSITIVE_INFINITY;
      const bRank = Number.isFinite(b.level.rank) ? b.level.rank : Number.POSITIVE_INFINITY;
      return aRank - bRank || a.rawIndex - b.rawIndex;
    })
    .map(({ level }) => ({ level, idx: -1 }));
  const variantsByTarget = new Map();
  const ordinaryByName = new Map();
  ordinaryEntries.forEach(({ level }) => {
    const name = level.name;
    if (typeof name === 'string' && name.length > 0 && !ordinaryByName.has(name)) {
      ordinaryByName.set(name, level);
    }
  });
  const unassignedVariants = [];

  rankedVariantEntries.forEach(entry => {
    const targetName = getVariantTargetName(entry.level);
    if (!targetName) return;
    const target = ordinaryByName.get(targetName);
    if (!target) {
      unassignedVariants.push(entry);
      return;
    }
    if (!variantsByTarget.has(target._id)) variantsByTarget.set(target._id, []);
    variantsByTarget.get(target._id).push(entry);
  });
  variantsByTarget.forEach(variants => variants.sort((a, b) => a.idx - b.idx));

  if (!ordinaryEntries.length && !unassignedVariants.length) {
    list.innerHTML = '<div class="rankings-empty">No ranked levels yet. Import a list or add a level to get started.</div>';
  } else {
    const ordinaryRanks = new Map(ordinaryEntries.map((entry, index) => [entry.level._id, index + 1]));
    const renderVariant = ({ level, idx }) => {
      return renderRankCard(level, idx, 0, {
        ordinaryRankedCount: ordinaryEntries.length,
        variant: true,
        matches: matchesRankingFilters(level, true, filter, fieldKeys),
        detailOpenById,
        mid,
        lo,
        hi,
      });
    };
    const mainCards = ordinaryEntries.map(({ level, idx }, logicalIndex) => {
      const variants = variantsByTarget.get(level._id) ?? [];
      const baseMatches = matchesRankingFilters(level, false, filter, fieldKeys);
      const variantMatches = variants.some(({ level: variant }) =>
        matchesRankingFilters(variant, true, filter, fieldKeys)
      );
      const matches = baseMatches || variantMatches;
      const children = variants.length
        ? `<div class="rank-list-variants">${variants.map(renderVariant).join('')}</div>`
        : '';
      return renderRankCard(level, idx, ordinaryRanks.get(level._id), {
        ordinaryRankedCount: ordinaryEntries.length,
        logicalIndex,
        matches,
        contextOnly: rankingFilters.variant === 'variant' && !baseMatches && variantMatches,
        children,
        detailOpenById,
        mid,
        lo,
        hi,
      });
    });
    const orphanCards = unassignedVariants.length
      ? `<section class="rank-list-unassigned-variants">
          <h4>Unassigned variants</h4>
          ${unassignedVariants.map(renderVariant).join('')}
        </section>`
      : '';
    list.innerHTML = `${mainCards.join('')}${orphanCards}`;
    const hasActiveFilters = !!filter || !!rankingFilters.tag || !!rankingFilters.creator ||
      rankingFilters.variant !== 'any' || !!rankingFilters.missing;
    if (hasActiveFilters && !list.querySelector('.rank-list-card:not([hidden])')) {
      list.insertAdjacentHTML('afterbegin', '<div class="rankings-filter-empty">No levels match these filters.</div>');
    }
  }

  renderRankingsSummary();

  if (!state.rankingsInteractionSetup) {
    setupRankingsInteraction(list);
    state.rankingsInteractionSetup = true;
  }
}
