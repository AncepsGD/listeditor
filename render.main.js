import { renderComparison, renderPendingSelector, renderRankings, renderContradictions, renderStats } from './render.split.js?v=20261227-ranking-filters';

export function renderAll() {
  renderComparison();
  renderPendingSelector();
  renderRankings();
  renderContradictions();
  renderStats();
}

document.addEventListener('dl:render', renderAll);
export default { renderAll };