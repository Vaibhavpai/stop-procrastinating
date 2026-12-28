"""Canonical UI strings and Sarvam-powered cached translations for all 15 languages."""
import asyncio
import json
import logging
import re
import threading

from app import languages
from app.services import sarvam

BASE_STRINGS = {
    "brand_sub": "Focus workspace",
    "nav_workspace": "Workspace",
    "nav_account": "Account",
    "nav_today": "Overview",
    "nav_focus": "Focus Session",
    "nav_tasks": "Tasks",
    "nav_calendar": "Calendar",
    "nav_goals": "Goals",
    "nav_league": "League",
    "nav_friends": "Friends",
    "nav_chat": "Assistant",
    "nav_notes": "Memory",
    "nav_profile": "Profile & Settings",
    "title_today": "Overview",
    "sub_today": "Focus on one tiny step right now.",
    "title_focus": "Focus Session",
    "sub_focus": "Quick start or tell the agent what you're locking in on.",
    "title_tasks": "Tasks",
    "sub_tasks": "Break big tasks down, reschedule, or send to Google Calendar.",
    "title_calendar": "Calendar & Planner",
    "sub_calendar": "Click any day to expand into a 24-hour hour-by-hour planner.",
    "title_goals": "Goals",
    "sub_goals": "Set daily, short-term, and long-term goals with clear durations.",
    "title_league": "Weekly League",
    "sub_league": "Compete with bots and friends using real XP from tasks, goals & streaks.",
    "title_friends": "Friends & Streaks",
    "sub_friends": "Add friends by code and keep each other consistent.",
    "title_chat": "Assistant",
    "sub_chat": "Same LangGraph agent as WhatsApp — plus bill/PDF uploads.",
    "title_notes": "Memory",
    "sub_notes": "Semantic notes and document recall powered by pgvector.",
    "title_profile": "Profile & Settings",
    "sub_profile": "Manage your schedule, buddy links, and call nudges.",
    "btn_enable_alerts": "Enable alerts",
    "btn_start_sprint": "Start sprint",
    "btn_new_task": "New task",
    "btn_mark_done": "Mark done",
    "btn_done": "Done",
    "btn_snooze": "Snooze +30m",
    "btn_open_assistant": "Open assistant",
    "btn_stop_session": "Stop session",
    "btn_view_all": "View all",
    "btn_add_task": "Add task",
    "btn_break_ai": "Break it down with AI",
    "btn_save": "Save",
    "btn_cancel": "Cancel",
    "btn_edit": "Edit",
    "btn_send": "Send",
    "btn_listen": "Listen",
    "btn_stop": "Stop",
    "btn_search": "Search",
    "btn_save_note": "Save note",
    "btn_create_goal": "Create goal",
    "btn_checkin": "Check in +1",
    "btn_mark_complete": "Mark complete",
    "btn_copy": "Copy",
    "btn_add": "Add",
    "btn_save_profile": "Save profile",
    "kpi_open_tasks": "Open tasks",
    "kpi_done_7d": "Done (7 days)",
    "kpi_streak": "Current streak",
    "kpi_active_hours": "Active hours",
    "hero_eyebrow": "Do only this now",
    "hero_empty": "You're caught up. Add a task or chat with the assistant.",
    "up_next": "Up next",
    "weekly_momentum": "Weekly momentum",
    "quick_shortcuts": "Quick shortcuts",
    "daily_motivation": "Daily motivation",
    "quick_start": "Quick Start",
    "describe_focus": "Describe what you're focusing on",
    "setup_ai": "Set up with AI",
    "start_focus": "Start Focus Session",
    "monitor_title": "Vision Focus Monitor (On-Device)",
    "alert_title": "Hey — Lock back in!",
    "alert_resume": "I'm back — resume focus",
    "filter_all": "All",
    "filter_daily": "Daily",
    "filter_short": "Short-term",
    "filter_long": "Long-term",
    "set_new_goal": "Set a new goal",
    "save_to_memory": "Save to memory",
    "search_memory": "Search memory",
    "league_standings": "League Standings",
    "how_earn_xp": "How to earn XP",
    "streak_leaderboard": "Streak leaderboard",
    "your_friend_code": "Your friend code",
    "add_a_friend": "Add a friend",
    "edit_profile": "Edit profile",
    "desktop_notif": "Desktop notifications & sound",
    "danger_zone": "Danger zone",
    "delete_my_data": "Delete my data",
}

_cache: dict[str, dict[str, str]] = {"en-IN": dict(BASE_STRINGS)}
_lock = threading.Lock()


async def _translate_chunk(chunk: dict[str, str], name: str, code: str) -> dict[str, str]:
    try:
        # Join values with a unique separator so Sarvam's fast /translate API works in 1 call
        keys = list(chunk.keys())
        text = "\n|||\n".join(chunk[k] for k in keys)
        d = await sarvam._post("/translate", json={
            "input": text,
            "source_language_code": "en-IN",
            "target_language_code": code,
            "model": "mayura:v1",
        })
        parts = [p.strip() for p in (d.get("translated_text") or "").split("|||")]
        if len(parts) == len(keys):
            return {k: (parts[i] or chunk[k]) for i, k in enumerate(keys)}
    except Exception:
        logging.warning("mayura translate failed for %s; falling back to chat", code)
    try:
        reply = await sarvam.chat([
            {
                "role": "system",
                "content": (
                    f"Translate every JSON value below into concise {name} ({code}). "
                    "Keep keys unchanged. Output ONLY valid JSON."
                ),
            },
            {"role": "user", "content": json.dumps(chunk, ensure_ascii=False)},
        ], [])
        raw = (reply.get("content") or "").strip()
        match = re.search(r"\{.*\}", raw, re.S)
        if match:
            parsed = json.loads(match.group(0))
            return {k: str(parsed.get(k) or v) for k, v in chunk.items()}
    except Exception:
        logging.exception("i18n chunk translation failed for %s", code)
    return dict(chunk)


async def get_translations(lang: str) -> dict[str, str]:
    code = languages.normalize_lang(lang)
    if code in _cache:
        return _cache[code]
    name = languages.lang_name(code)
    items = list(BASE_STRINGS.items())
    chunks = [dict(items[i:i + 15]) for i in range(0, len(items), 15)]
    results = await asyncio.gather(*[_translate_chunk(ch, name, code) for ch in chunks])
    merged: dict[str, str] = {}
    for part in results:
        merged.update(part)
    # Cache only if at least half of strings actually changed from English
    changed = sum(1 for k, v in merged.items() if v != BASE_STRINGS[k])
    if changed >= len(BASE_STRINGS) // 3:
        with _lock:
            _cache[code] = merged
    return merged
