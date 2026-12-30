import { parseJSONWithRepair, state } from './state.js';
import { setRankedListOrder } from './logic.js';

function decodeEntities(value) {
  const decoder = document.createElement('textarea');
  decoder.innerHTML = value;
  return decoder.value;
}

function prepareText(value) {
  return decodeEntities(value)
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|li|h[1-6]|tr|section)>/gi, '\n')
    .replace(/<[^>]*>/g, '');
}

function cleanCandidate(value) {
  let title = value
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+/, '')
    .replace(/^\s*#?\d+\s*(?:[|.):\-–]\s*)/, '')
    .replace(/^\s*>\s*/, '')
    .replace(/\*\*/g, '')
    .trim();

  const withCreator = title.match(/^(.*?)by\s+[^|]*\s*\|/);
  if (withCreator) title = withCreator[1].trim();

  title = title.replace(/\s+/g, ' ').trim();
  if (
    !title ||
    /^#?\d+$/.test(title) ||
    /^(?:completed in|runs?|benchmark|showcase)$/i.test(title) ||
    /^id\s*:/i.test(title) ||
    /^\d+(?:\.\d+)?\s*[–-]\s*\d+(?:\.\d+)?%/i.test(title)
  ) return '';

  return title;
}

function nameKey(name) {
  return name.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function extractJsonLevelNames(jsonText) {
  const parsed = parseJSONWithRepair(jsonText).value;
  const records = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object' && Array.isArray(parsed.levels)
      ? parsed.levels
      : parsed && typeof parsed === 'object' && Array.isArray(parsed.data)
        ? parsed.data
      : parsed && typeof parsed === 'object'
        ? [parsed]
        : null;

  if (!records) {
    throw new Error('Expected a JSON array, an object with a "levels" or "data" array, or a single level object.');
  }

  const seen = new Set();
  const names = [];
  for (const record of records) {
    const nestedLevel = record && typeof record.level === 'object' ? record.level : null;
    const rawName = typeof record === 'string'
      ? record
      : record && typeof record === 'object'
        ? [
          record.name,
          nestedLevel?.name,
          nestedLevel?.title,
          typeof record.level === 'string' ? record.level : null,
          record.title,
        ].find(value => value != null && String(value).trim())
        : '';
    const name = String(rawName ?? '').trim();
    const key = nameKey(name);
    if (name && key && !seen.has(key)) {
      seen.add(key);
      names.push(name);
    }
  }

  if (!names.length) {
    throw new Error('No level names found. Expected name, title, level, or nested level.name fields.');
  }
  return names;
}

function extractLevelNames(value) {
  const lines = prepareText(value).split(/\r?\n/);
  const candidates = [];

  for (let i = 0; i < lines.length; i++) {
    if (!/completed in/i.test(lines[i])) continue;

    const sameLineTitle = cleanCandidate(lines[i].split(/completed in/i)[0]);
    if (sameLineTitle) {
      candidates.push(sameLineTitle);
      continue;
    }

    for (let j = i - 1; j >= 0; j--) {
      const previousLineTitle = cleanCandidate(lines[j]);
      if (previousLineTitle) {
        candidates.push(previousLineTitle);
        break;
      }
    }
  }

  for (const line of lines) {
    if (/!\[[^\]]*\]\([^)]*\)/.test(line)) {
      const imageLineTitle = cleanCandidate(line);
      if (imageLineTitle) candidates.push(imageLineTitle);
    }
  }

  for (const line of lines) {
    const candidate = cleanCandidate(line);
    if (
      candidate &&
      !/completed in|showcase|^\s*id\s*:/i.test(candidate) &&
      !/^\d+(?:\.\d+)?\s*[–-]\s*\d+(?:\.\d+)?%/i.test(line)
    ) candidates.push(candidate);
  }

  const seen = new Set();
  return candidates.filter(name => {
    const key = nameKey(name);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function isJsonInput(value) {
  const trimmed = value.trim().replace(/^\uFEFF/, '');
  return /^(?:\{|\[|```)/.test(trimmed);
}

function extractInputNames(value) {
  const trimmed = value.trim().replace(/^\uFEFF/, '');
  return isJsonInput(value) ? extractJsonLevelNames(trimmed) : extractLevelNames(value);
}

function estimateInsertionPosition(source, sourceIndex, merged, sourcePositions) {
  const sourceProgress = source.length > 1 ? sourceIndex / (source.length - 1) : 0.5;
  const anchors = [];
  for (let mergedIndex = 0; mergedIndex < merged.length; mergedIndex++) {
    const anchorSourceIndex = sourcePositions.get(nameKey(merged[mergedIndex]));
    if (anchorSourceIndex !== undefined) anchors.push({ mergedIndex, sourceIndex: anchorSourceIndex });
  }

  const preceding = anchors
    .filter(anchor => anchor.sourceIndex < sourceIndex)
    .sort((left, right) => right.sourceIndex - left.sourceIndex)[0];
  const following = anchors
    .filter(anchor => anchor.sourceIndex > sourceIndex)
    .sort((left, right) => left.sourceIndex - right.sourceIndex)[0];

  let targetIndex = sourceProgress * merged.length;
  if (preceding && following && preceding.mergedIndex < following.mergedIndex) {
    const fraction = (sourceIndex - preceding.sourceIndex) / (following.sourceIndex - preceding.sourceIndex);
    const firstSlot = preceding.mergedIndex + 1;
    targetIndex = firstSlot + fraction * (following.mergedIndex - firstSlot);
  } else if (preceding && !following) {
    targetIndex = preceding.mergedIndex + 1 + sourceProgress * merged.length;
  } else if (following && !preceding) {
    targetIndex = following.mergedIndex - (1 - sourceProgress) * merged.length;
  }
  targetIndex = Math.max(0, Math.min(merged.length, targetIndex));

  return { anchors, targetIndex };
}

function estimateWeightedInsertionIndex(name, rankingLists, merged, rankingPositions) {
  const key = nameKey(name);
  let weightedTarget = 0;
  let totalWeight = 0;
  const scoreChanges = new Array(merged.length + 1).fill(0);
  let scoreAtStart = 0;

  rankingLists.forEach((source, sourceListIndex) => {
    const sourcePositions = rankingPositions[sourceListIndex];
    const sourceIndex = sourcePositions.get(key);
    if (sourceIndex === undefined) return;

    const weight = Math.pow(0.5, sourceListIndex);
    const { anchors, targetIndex } = estimateInsertionPosition(source, sourceIndex, merged, sourcePositions);
    weightedTarget += targetIndex * weight;
    totalWeight += weight;

    for (const anchor of anchors) {
      const wantsAfterAnchor = sourceIndex > anchor.sourceIndex;
      if (!wantsAfterAnchor) scoreAtStart += weight;
      scoreChanges[anchor.mergedIndex + 1] += wantsAfterAnchor ? weight : -weight;
    }
  });

  const targetIndex = totalWeight ? weightedTarget / totalWeight : merged.length;
  let bestIndex = 0;
  let bestScore = -Infinity;
  let bestDistance = Infinity;
  let score = scoreAtStart;
  for (let index = 0; index <= merged.length; index++) {
    if (index > 0) score += scoreChanges[index];
    const distance = Math.abs(index - targetIndex);
    if (score > bestScore || (score === bestScore && distance < bestDistance)) {
      bestIndex = index;
      bestScore = score;
      bestDistance = distance;
    }
  }
  return bestIndex;
}

function mergeRankedLists(rankingLists, outputLists) {
  const merged = [];
  const mergedKeys = new Set();
  const rankingPositions = rankingLists.map(source =>
    new Map(source.map((name, index) => [nameKey(name), index]))
  );

  rankingLists.forEach((source, sourceListIndex) => {
    source.forEach(name => {
      const key = nameKey(name);
      if (!key || mergedKeys.has(key)) return;

      const insertAt = sourceListIndex === 0
        ? merged.length
        : estimateWeightedInsertionIndex(name, rankingLists, merged, rankingPositions);
      merged.splice(insertAt, 0, name);
      mergedKeys.add(key);
    });
  });

  const allowedKeys = new Set(outputLists.flat().map(nameKey));
  const outputOnlyNames = [...new Map(
    outputLists.flat()
      .filter(name => !mergedKeys.has(nameKey(name)))
      .map(name => [nameKey(name), name])
  ).values()].sort((left, right) => left.localeCompare(right));

  return [...merged, ...outputOnlyNames].filter(name => allowedKeys.has(nameKey(name)));
}

const output = document.getElementById('merger-output');
const status = document.getElementById('merger-status');
const copyButton = document.getElementById('merger-copy-btn');
const applyOrderButton = document.getElementById('merger-apply-order-btn');
const mergerInputs = document.getElementById('merger-inputs');
const MERGER_STORAGE_KEY = 'demonListMergerState';
let nextListId = 1;
let pointerDrag = null;
let mergerSaveTimer = null;

function readMergerState() {
  try {
    const raw = localStorage.getItem(MERGER_STORAGE_KEY);
    if (!raw) return { state: null, error: null };

    const saved = JSON.parse(raw);
    if (!saved || !Array.isArray(saved.lists) || saved.lists.length < 2) {
      throw new Error('Saved merger data has an invalid list collection.');
    }

    const lists = saved.lists.map(list => {
      if (!list || typeof list.text !== 'string' ||
        typeof list.includeInOutput !== 'boolean' || typeof list.useForRanking !== 'boolean') {
        throw new Error('Saved merger list data is invalid.');
      }
      return list;
    });

    return {
      state: {
        lists,
        output: typeof saved.output === 'string' ? saved.output : '',
        hasResult: saved.hasResult === true,
      },
      error: null,
    };
  } catch (error) {
    return { state: null, error };
  }
}

function persistMergerState() {
  try {
    const lists = [...mergerInputs.querySelectorAll('.merger-input')].map(card => ({
      text: card.querySelector('textarea[id^="merger-list-"]').value,
      includeInOutput: card.querySelector('input[id^="merger-output-enabled-"]').checked,
      useForRanking: card.querySelector('input[id^="merger-ranking-enabled-"]').checked,
    }));
    localStorage.setItem(MERGER_STORAGE_KEY, JSON.stringify({
      lists,
      output: output.value,
      hasResult: !copyButton.disabled && Boolean(output.value),
    }));
  } catch (error) {
    status.textContent = `Could not save merger data in this browser: ${error.message}`;
  }
}

function queueMergerSave() {
  if (mergerSaveTimer) clearTimeout(mergerSaveTimer);
  mergerSaveTimer = setTimeout(() => {
    mergerSaveTimer = null;
    persistMergerState();
  }, 300);
}

function invalidateMergeResult() {
  output.value = '';
  copyButton.disabled = true;
  applyOrderButton.disabled = true;
  status.textContent = 'Merger inputs changed. Merge again to update the output.';
  queueMergerSave();
}

function showMergeError(message) {
  output.value = '';
  copyButton.disabled = true;
  applyOrderButton.disabled = true;
  status.textContent = message;
  persistMergerState();
}

function updateListLabels() {
  const cards = [...mergerInputs.querySelectorAll('.merger-input')];
  let rankingPriority = 0;
  cards.forEach((card, index) => {
    card.querySelector('.merger-list-label').textContent = `List ${index + 1}`;
    card.querySelector('.merger-remove-list').classList.toggle('hidden', cards.length <= 2);
    const isRankingSource = card.querySelector('input[id^="merger-ranking-enabled-"]').checked;
    card.querySelector('.merger-list-priority').textContent = isRankingSource
      ? `Ranking priority #${++rankingPriority}`
      : 'Whitelist only';
  });
}

function addListCard(initialState = {}, shouldInvalidate = true) {
  const listId = nextListId++;
  const card = document.createElement('div');
  card.className = 'merger-input';
  card.dataset.listId = String(listId);
  card.innerHTML = `
    <div class="merger-list-heading">
      <button class="btn merger-drag-handle" type="button" aria-label="Drag to set list priority" title="Drag to change ranking priority"><i class="fa-solid fa-grip-lines" aria-hidden="true"></i></button>
      <label class="field-label merger-list-label" for="merger-list-${listId}"></label>
      <span class="merger-list-priority"></span>
      <button class="btn merger-remove-list" type="button" aria-label="Remove this list"><i class="fa-solid fa-xmark" aria-hidden="true"></i> Remove</button>
    </div>
    <div class="merger-list-options">
      <label class="merger-list-option">
        <input id="merger-output-enabled-${listId}" type="checkbox" ${initialState.includeInOutput === false ? '' : 'checked'}>
        <span>Include in output</span>
      </label>
      <label class="merger-list-option">
        <input id="merger-ranking-enabled-${listId}" type="checkbox" ${initialState.useForRanking === false ? '' : 'checked'}>
        <span>Use for ranking opinions</span>
      </label>
    </div>
    <div class="merger-json-tools">
      <input id="merger-file-${listId}" class="hidden" type="file" accept=".json,application/json">
      <button id="merger-load-json-${listId}" class="btn" type="button"><i class="fa-solid fa-file-import" aria-hidden="true"></i> Load JSON</button>
      <button id="merger-paste-json-btn-${listId}" class="btn" type="button"><i class="fa-solid fa-paste" aria-hidden="true"></i> Paste JSON</button>
      <span id="merger-json-status-${listId}" class="hint" role="status" aria-live="polite"></span>
    </div>
    <div id="merger-paste-area-${listId}" class="merger-paste-area hidden">
      <textarea id="merger-paste-json-${listId}" class="field-input field-textarea merger-textarea" rows="6" placeholder="Paste JSON here…"></textarea>
      <div class="merger-json-tools">
        <button id="merger-convert-json-${listId}" class="btn btn-primary" type="button">Convert to Names</button>
        <button id="merger-cancel-json-${listId}" class="btn" type="button">Cancel</button>
      </div>
    </div>
    <textarea id="merger-list-${listId}" class="field-input field-textarea merger-textarea" rows="12" placeholder="Paste a ranked list, including Markdown titles and creator details…"></textarea>
  `;
  mergerInputs.appendChild(card);
  updateListLabels();

  const fileInput = card.querySelector(`#merger-file-${listId}`);
  const listInput = card.querySelector(`#merger-list-${listId}`);
  const jsonStatus = card.querySelector(`#merger-json-status-${listId}`);
  const pasteArea = card.querySelector(`#merger-paste-area-${listId}`);
  const pasteInput = card.querySelector(`#merger-paste-json-${listId}`);
  const outputEnabled = card.querySelector(`#merger-output-enabled-${listId}`);
  const rankingEnabled = card.querySelector(`#merger-ranking-enabled-${listId}`);
  listInput.value = typeof initialState.text === 'string' ? initialState.text : '';

  function applyJsonNames(jsonText, source) {
    try {
      const names = extractJsonLevelNames(jsonText);
      listInput.value = names.join('\n');
      jsonStatus.textContent = `Converted ${names.length} level names from ${source}.`;
      pasteArea.classList.add('hidden');
      pasteInput.value = '';
      invalidateMergeResult();
      return true;
    } catch (error) {
      jsonStatus.textContent = `Could not convert JSON: ${error.message}`;
      return false;
    }
  }

  card.querySelector(`#merger-load-json-${listId}`).addEventListener('click', () => fileInput.click());
  card.querySelector(`#merger-paste-json-btn-${listId}`).addEventListener('click', async () => {
    jsonStatus.textContent = '';
    try {
      if (!navigator.clipboard?.readText) {
        throw new Error('Clipboard reading is not available in this browser.');
      }
      const clipboardText = await navigator.clipboard.readText();
      if (!clipboardText.trim()) throw new Error('The clipboard is empty.');
      if (!applyJsonNames(clipboardText, 'clipboard JSON')) {
        pasteArea.classList.remove('hidden');
        pasteInput.focus();
      }
    } catch (error) {
      jsonStatus.textContent = `Could not paste JSON from the clipboard: ${error.message} Paste it into the field below instead.`;
      pasteArea.classList.remove('hidden');
      pasteInput.focus();
    }
  });

  listInput.addEventListener('paste', event => {
    const clipboardText = event.clipboardData?.getData('text') ?? '';
    if (!/^\s*(?:[\[{]|```)/.test(clipboardText)) return;

    try {
      const names = extractJsonLevelNames(clipboardText);
      event.preventDefault();
      listInput.value = names.join('\n');
      jsonStatus.textContent = `Converted ${names.length} level names from pasted JSON.`;
      invalidateMergeResult();
    } catch (error) {
      jsonStatus.textContent = `Could not convert pasted JSON: ${error.message}`;
    }
  });

  pasteInput.addEventListener('paste', event => {
    const clipboardText = event.clipboardData?.getData('text') ?? '';
    if (!clipboardText.trim()) return;
    try {
      const names = extractJsonLevelNames(clipboardText);
      event.preventDefault();
      listInput.value = names.join('\n');
      jsonStatus.textContent = `Converted ${names.length} level names from pasted JSON.`;
      pasteArea.classList.add('hidden');
      pasteInput.value = '';
      invalidateMergeResult();
    } catch (error) {
      jsonStatus.textContent = `Could not convert pasted JSON: ${error.message}`;
    }
  });

  card.querySelector(`#merger-convert-json-${listId}`).addEventListener('click', () => {
    applyJsonNames(pasteInput.value, 'pasted JSON');
  });
  card.querySelector(`#merger-cancel-json-${listId}`).addEventListener('click', () => {
    pasteInput.value = '';
    pasteArea.classList.add('hidden');
    jsonStatus.textContent = '';
  });

  fileInput.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    if (!file) return;

    try {
      const namesLoaded = applyJsonNames(await file.text(), `file "${file.name}"`);
      if (!namesLoaded) jsonStatus.textContent = `Could not load ${file.name}. ${jsonStatus.textContent}`;
    } catch (error) {
      jsonStatus.textContent = `Could not read ${file.name}: ${error.message}`;
    } finally {
      fileInput.value = '';
    }
  });

  card.querySelector('.merger-remove-list').addEventListener('click', () => {
    card.remove();
    updateListLabels();
    invalidateMergeResult();
  });
  listInput.addEventListener('input', invalidateMergeResult);
  outputEnabled.addEventListener('change', invalidateMergeResult);
  rankingEnabled.addEventListener('change', () => {
    updateListLabels();
    invalidateMergeResult();
  });

  const dragHandle = card.querySelector('.merger-drag-handle');
  dragHandle.addEventListener('pointerdown', event => {
    event.preventDefault();
    pointerDrag = { card, pointerId: event.pointerId };
    dragHandle.setPointerCapture(event.pointerId);
    card.classList.add('is-dragging');
  });
  dragHandle.addEventListener('pointermove', event => {
    if (pointerDrag?.card !== card || pointerDrag.pointerId !== event.pointerId) return;
    const target = document.elementFromPoint(event.clientX, event.clientY)?.closest('.merger-input');
    mergerInputs.querySelectorAll('.drag-target').forEach(item => item.classList.remove('drag-target'));
    if (target && target !== card) target.classList.add('drag-target');
  });

  const finishPointerDrag = (event, shouldPlace) => {
    if (pointerDrag?.card !== card || pointerDrag.pointerId !== event.pointerId) return;
    const target = document.elementFromPoint(event.clientX, event.clientY)?.closest('.merger-input');
    let orderChanged = false;
    if (shouldPlace && target && target !== card) {
      const bounds = target.getBoundingClientRect();
      const insertBefore = event.clientY < bounds.top + bounds.height / 2;
      if (insertBefore && card.nextSibling !== target) {
        mergerInputs.insertBefore(card, target);
        orderChanged = true;
      } else if (!insertBefore && target.nextSibling !== card) {
        mergerInputs.insertBefore(card, target.nextSibling);
        orderChanged = true;
      }
    }

    pointerDrag = null;
    card.classList.remove('is-dragging');
    mergerInputs.querySelectorAll('.drag-target').forEach(target => target.classList.remove('drag-target'));
    if (orderChanged) {
      updateListLabels();
      invalidateMergeResult();
    }
  };
  dragHandle.addEventListener('pointerup', event => finishPointerDrag(event, true));
  dragHandle.addEventListener('pointercancel', event => finishPointerDrag(event, false));
  if (shouldInvalidate) invalidateMergeResult();
}

const { state: savedMergerState, error: mergerLoadError } = readMergerState();
if (savedMergerState) {
  savedMergerState.lists.forEach(list => addListCard(list, false));
  output.value = savedMergerState.output;
  copyButton.disabled = !savedMergerState.hasResult || !savedMergerState.output;
  applyOrderButton.disabled = copyButton.disabled;
  status.textContent = copyButton.disabled
    ? 'Restored saved merger lists. Merge again to generate an output.'
    : 'Restored saved merger lists and output.';
} else {
  addListCard({}, false);
  addListCard({}, false);
  if (mergerLoadError) {
    status.textContent = `Could not restore saved merger data: ${mergerLoadError.message}`;
  }
}
window.addEventListener('beforeunload', persistMergerState);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') persistMergerState();
});
document.getElementById('merger-add-list-btn').addEventListener('click', addListCard);

document.getElementById('merger-merge-btn').addEventListener('click', () => {
  const cards = [...mergerInputs.querySelectorAll('.merger-input')];
  const rankingLists = [];
  const outputLists = [];
  try {
    for (const [index, card] of cards.entries()) {
      const listInput = card.querySelector('textarea[id^="merger-list-"]');
      const includeInOutput = card.querySelector('input[id^="merger-output-enabled-"]').checked;
      const useForRanking = card.querySelector('input[id^="merger-ranking-enabled-"]').checked;
      if (!includeInOutput && !useForRanking) continue;

      const isJson = isJsonInput(listInput.value);
      const names = extractInputNames(listInput.value);
      if (!names.length) {
        showMergeError(`Please add ranked text or JSON to List ${index + 1}, or disable its output and ranking options.`);
        return;
      }
      if (isJson) listInput.value = names.join('\n');
      if (includeInOutput) outputLists.push(names);
      if (useForRanking) rankingLists.push(names);
    }
  } catch (error) {
    showMergeError(`Could not convert JSON input: ${error.message}`);
    return;
  }

  if (!outputLists.length) {
    showMergeError('Select at least one list to include in the output.');
    return;
  }
  if (!rankingLists.length) {
    showMergeError('Select at least one list to provide ranking opinions.');
    return;
  }

  const names = mergeRankedLists(rankingLists, outputLists);
  const totalRankingEntries = rankingLists.reduce((total, list) => total + list.length, 0);
  output.value = names.join('\n');
  copyButton.disabled = false;
  applyOrderButton.disabled = false;
  const whitelistCount = cards.filter(card =>
    card.querySelector('input[id^="merger-output-enabled-"]').checked &&
    !card.querySelector('input[id^="merger-ranking-enabled-"]').checked
  ).length;
  status.textContent = `Compared ${rankingLists.length} ranking lists (${totalRankingEntries} entries); output ${names.length} unique levels from ${outputLists.length} selected lists. Existing higher-priority placements stay fixed; new levels use weighted placement estimates, with higher-priority lists weighted more. ${whitelistCount} whitelist-only list${whitelistCount === 1 ? '' : 's'} provided no ranking opinion.`;
  persistMergerState();
});

applyOrderButton.addEventListener('click', () => {
  const outputNames = output.value.split(/\r?\n/).map(name => name.trim()).filter(Boolean);
  if (!outputNames.length) {
    status.textContent = 'Merge the lists before applying their order.';
    return;
  }
  if (!state.rankedList.length) {
    status.textContent = 'Load a list in the editor before applying the output order.';
    return;
  }

  const outputPositions = new Map(outputNames.map((name, index) => [nameKey(name), index]));
  const currentKeys = new Set(state.rankedList.map(level => nameKey(level.name)));
  const missingCount = outputNames.filter(name => !currentKeys.has(nameKey(name))).length;
  const matchedSlots = [];
  const matchedLevels = [];
  state.rankedList.forEach((level, index) => {
    if (!outputPositions.has(nameKey(level.name))) return;
    matchedSlots.push(index);
    matchedLevels.push(level);
  });

  if (!matchedLevels.length) {
    status.textContent = `No output levels matched the current ranked list. ${missingCount} output level(s) were skipped because they are not currently ranked.`;
    return;
  }

  matchedLevels.sort((left, right) =>
    outputPositions.get(nameKey(left.name)) - outputPositions.get(nameKey(right.name))
  );
  const reorderedLevels = state.rankedList.slice();
  matchedSlots.forEach((slot, index) => {
    reorderedLevels[slot] = matchedLevels[index];
  });
  const changedPositions = matchedSlots.filter((slot, index) =>
    reorderedLevels[slot] !== state.rankedList[slot]
  ).length;
  if (changedPositions) setRankedListOrder(reorderedLevels);

  status.textContent = changedPositions
    ? `Applied output order to ${changedPositions} ranked level position(s). Unmatched levels stayed in place.${missingCount ? ` ${missingCount} output level(s) were skipped because they are not currently ranked.` : ''}`
    : `The matched ranked levels already follow the output order.${missingCount ? ` ${missingCount} output level(s) were skipped because they are not currently ranked.` : ''}`;
});

copyButton.addEventListener('click', async () => {
  if (!output.value) return;

  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(output.value);
    } else {
      output.focus();
      output.select();
      if (!document.execCommand('copy')) throw new Error('Clipboard access is unavailable.');
    }
    status.textContent = `Copied ${output.value.split('\n').length} level names.`;
  } catch (error) {
    status.textContent = `Could not copy the list: ${error.message}`;
  }
});
