/**
 * Reading Statistics & Daily Goals Engine for পড়াশোনা
 */
import { db } from './db.js';

export function todayKey(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export async function recordReadingActivity({ seconds = 0, pagesTurned = 0 } = {}) {
  const id = todayKey();
  const existing = (await db.get('stats', id)) || { id, seconds: 0, pages: 0, updatedAt: Date.now() };
  existing.seconds += seconds;
  existing.pages += pagesTurned;
  existing.updatedAt = Date.now();
  await db.put('stats', existing);
  return existing;
}

export async function getReadingDashboardData() {
  const [allStats, books, annotations, vocab, goalMin] = await Promise.all([
    db.getAll('stats'),
    db.getAll('books'),
    db.getAll('annotations'),
    db.getAll('vocab'),
    db.getSetting('dailyGoalMinutes', 25)
  ]);

  const byDay = new Map(allStats.map((s) => [s.id, s]));
  const last7 = [];
  for (let i = 6; i >= 0; i--) {
    const dt = new Date();
    dt.setDate(dt.getDate() - i);
    const key = todayKey(dt);
    const row = byDay.get(key) || { seconds: 0, pages: 0 };
    last7.push({
      key,
      label: dt.toLocaleDateString(undefined, { weekday: 'short' }),
      minutes: Math.round((row.seconds || 0) / 60),
      pages: row.pages || 0
    });
  }

  // Compute consecutive day streak
  let streak = 0;
  for (let i = 0; i < 365; i++) {
    const dt = new Date();
    dt.setDate(dt.getDate() - i);
    const row = byDay.get(todayKey(dt));
    if (row && (row.seconds >= 30 || row.pages > 0)) {
      streak++;
    } else if (i > 0) {
      break;
    }
  }

  const todayRow = byDay.get(todayKey()) || { seconds: 0, pages: 0 };
  const todayMinutes = Math.round((todayRow.seconds || 0) / 60);
  const totalMinutes = Math.round(allStats.reduce((sum, r) => sum + (r.seconds || 0), 0) / 60);
  const totalPages = allStats.reduce((sum, r) => sum + (r.pages || 0), 0);
  const completedBooks = books.filter((b) => b.totalPages > 0 && b.currentPage >= b.totalPages).length;

  return {
    goalMinutes: Number(goalMin) || 25,
    todayMinutes,
    todayPages: todayRow.pages || 0,
    totalMinutes,
    totalPages,
    streak,
    completedBooks,
    totalBooks: books.length,
    totalQuotes: annotations.length,
    totalVocab: vocab.length,
    last7
  };
}

export function renderStatsViewHtml(data) {
  const pct = Math.min(100, Math.round((data.todayMinutes / Math.max(1, data.goalMinutes)) * 100));
  const circumference = 2 * Math.PI * 44;
  const dashOffset = circumference * (1 - pct / 100);
  const maxMin = Math.max(data.goalMinutes, ...data.last7.map((d) => d.minutes), 10);

  const barsSvg = data.last7.map((d, idx) => {
    const x = 22 + idx * 54;
    const h = Math.max(4, Math.round((d.minutes / maxMin) * 110));
    const y = 132 - h;
    const isToday = idx === data.last7.length - 1;
    return `
      <g>
        <rect x="${x}" y="${y}" width="30" height="${h}" rx="6" fill="${isToday ? '#d99b26' : '#c85d42'}" opacity="${isToday ? '1' : '0.78'}"/>
        <text x="${x + 15}" y="${y - 6}" text-anchor="middle" fill="#b9c1d0" font-size="10">${d.minutes}m</text>
        <text x="${x + 15}" y="152" text-anchor="middle" fill="#8490a6" font-size="11">${d.label}</text>
      </g>
    `;
  }).join('');

  return `
    <div class="stats-grid">
      <div class="stat-tile" style="display:flex;align-items:center;gap:14px;">
        <svg width="104" height="104" viewBox="0 0 104 104" style="flex-shrink:0;">
          <circle cx="52" cy="52" r="44" fill="none" stroke="rgba(255,255,255,0.09)" stroke-width="8"/>
          <circle cx="52" cy="52" r="44" fill="none" stroke="#d99b26" stroke-width="8" stroke-linecap="round"
            stroke-dasharray="${circumference.toFixed(1)}" stroke-dashoffset="${dashOffset.toFixed(1)}"
            transform="rotate(-90 52 52)"/>
          <text x="52" y="50" text-anchor="middle" fill="#f6f1e7" font-size="18" font-weight="700">${pct}%</text>
          <text x="52" y="67" text-anchor="middle" fill="#8490a6" font-size="10">Today</text>
        </svg>
        <div>
          <div class="eyebrow">Daily Goal</div>
          <div class="stat-num" style="font-size:1.45rem;">${data.todayMinutes} / ${data.goalMinutes}m</div>
          <div class="setting-desc">${data.todayPages} pages read today</div>
        </div>
      </div>

      <div class="stat-tile">
        <div class="eyebrow">Reading Streak</div>
        <div class="stat-num">${data.streak} <span style="font-size:1rem;color:var(--text-secondary);">days</span></div>
        <div class="setting-desc">Total: ${data.totalMinutes} mins · ${data.totalPages} pages</div>
      </div>

      <div class="stat-tile">
        <div class="eyebrow">Library Mastery</div>
        <div class="stat-num">${data.completedBooks} / ${data.totalBooks}</div>
        <div class="setting-desc">${data.totalQuotes} quotes · ${data.totalVocab} words saved</div>
      </div>
    </div>

    <div class="chart-card">
      <div class="eyebrow" style="margin-bottom:8px;">Last 7 Days Reading Rhythm (Minutes)</div>
      <svg viewBox="0 0 410 164" style="width:100%;max-width:560px;height:auto;display:block;">
        <line x1="12" y1="132" x2="396" y2="132" stroke="rgba(255,255,255,0.12)" stroke-width="1"/>
        ${barsSvg}
      </svg>
    </div>
  `;
}
