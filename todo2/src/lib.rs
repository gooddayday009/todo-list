//! NSH 前端访问本地 SQLite 待办数据库的桥接层。

use nsh_core::prelude::*;
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};
mod webhook;
mod island_input;

#[native_module("todo2/native")]
fn native(registry: &mut Registry) {
    registry.module::<Tasks>().module::<Backup>().module::<webhook::Webhooks>().module::<Settings>().module::<island_input::IslandInput>();
}

#[derive(Clone, JsObject, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Task {
    pub id: i64,
    pub title: String,
    pub note: String,
    pub status: i64,
    pub date: String,
    pub remind_at: Option<i64>,
    pub remind_fired_at: Option<i64>,
    pub sort_order: i64,
    pub created_at: i64,
    pub completed_at: Option<i64>,
}

#[derive(JsObject)]
pub struct LegacyUi {
    pub mode: Option<String>,
    pub opacity: Option<i64>,
    pub top_dock: Option<bool>,
    pub x: Option<i64>,
    pub y: Option<i64>,
}

/// 读取旧版本的轻量界面设置。
#[module]
pub struct Settings;

#[module]
impl Settings {
    /// 测试用临时数据库时，界面设置也从临时目录读取。
    pub fn legacy() -> Result<LegacyUi, String> {
        let path = if test_db_env().is_some() {
            database_path()?.with_file_name("settings.json")
        } else {
            let root = PathBuf::from(std::env::var_os("APPDATA").ok_or("无法定位 APPDATA")?);
            ["com.todo2.app", "com.weldd2.app", "com.weldd.app"]
                .into_iter()
                .map(|dir| root.join(dir).join("settings.json"))
                .find(|candidate| candidate.exists())
                .unwrap_or_else(|| root.join("com.todo2.app").join("settings.json"))
        };
        let value: serde_json::Value = match std::fs::read(path) {
            Ok(bytes) => serde_json::from_slice(&bytes).map_err(|e| e.to_string())?,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => serde_json::Value::Null,
            Err(e) => return Err(e.to_string()),
        };
        Ok(LegacyUi {
            mode: value.get("mode").and_then(|v| v.as_str()).map(str::to_owned),
            opacity: value.get("ui_opacity").and_then(|v| v.as_i64()),
            top_dock: value.get("top_dock").and_then(|v| v.as_bool()),
            x: value.get("pos_x").and_then(|v| v.as_i64()),
            y: value.get("pos_y").and_then(|v| v.as_i64()),
        })
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ExportFile<'a> {
    format: &'a str,
    version: u32,
    exported_at: i64,
    tasks: &'a [Task],
}

#[derive(Deserialize)]
struct ImportFile {
    format: String,
    version: u32,
    tasks: Vec<Task>,
}

/// JSON 备份导出与合并导入（兼容旧版备份文件）。
#[module]
pub struct Backup;

#[module]
impl Backup {
    /// 导出全部任务，取消时返回空值。
    pub fn export() -> Result<Option<String>, String> {
        let Some(path) = rfd::FileDialog::new().add_filter("todo2 备份", &["json"]).set_file_name("todo2-backup.json").save_file() else { return Ok(None) };
        let conn = db()?;
        let mut stmt = conn.prepare("SELECT id,title,note,status,date,remind_at,remind_fired_at,sort_order,created_at,completed_at FROM tasks ORDER BY date,id").map_err(|e| e.to_string())?;
        let rows = stmt.query_map([], read_task).map_err(|e| e.to_string())?;
        let tasks = rows.collect::<rusqlite::Result<Vec<_>>>().map_err(|e| e.to_string())?;
        let file = ExportFile { format: "todo2-export", version: 1, exported_at: now_ms(), tasks: &tasks };
        let json = serde_json::to_string_pretty(&file).map_err(|e| e.to_string())?;
        std::fs::write(&path, json).map_err(|e| e.to_string())?;
        Ok(Some(format!("已导出 {} 条任务：{}", tasks.len(), path.display())))
    }

    /// 合并导入备份，重复任务跳过。
    pub fn import() -> Result<Option<String>, String> {
        let Some(path) = rfd::FileDialog::new().add_filter("todo2 备份", &["json"]).pick_file() else { return Ok(None) };
        let raw = std::fs::read_to_string(path).map_err(|e| e.to_string())?;
        let file: ImportFile = serde_json::from_str(&raw).map_err(|_| "不是有效的 todo2 备份文件".to_string())?;
        if file.format != "todo2-export" && file.format != "weldd-export" { return Err("不是受支持的备份文件".into()); }
        if file.version > 1 { return Err("备份文件版本过新".into()); }
        let mut conn = db()?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let mut existing: HashSet<(i64, String)> = {
            let mut stmt = tx.prepare("SELECT created_at,title FROM tasks").map_err(|e| e.to_string())?;
            let rows = stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?))).map_err(|e| e.to_string())?;
            rows.collect::<rusqlite::Result<_>>().map_err(|e| e.to_string())?
        };
        let mut imported = 0;
        let mut skipped = 0;
        for task in file.tasks {
            let key = (task.created_at, task.title.clone());
            if task.title.trim().is_empty() || existing.contains(&key) { skipped += 1; continue; }
            tx.execute("INSERT INTO tasks (title,note,status,date,remind_at,remind_fired_at,sort_order,created_at,completed_at) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9)", params![task.title,task.note,task.status,task.date,task.remind_at,task.remind_fired_at,task.sort_order,task.created_at,task.completed_at]).map_err(|e| e.to_string())?;
            existing.insert(key);
            imported += 1;
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(Some(format!("导入完成：新增 {imported} 条，跳过 {skipped} 条")))
    }
}

fn test_db_env() -> Option<std::ffi::OsString> {
    std::env::var_os("TODO2_DB").or_else(|| std::env::var_os("WELDD_NSH_DB"))
}

fn database_path() -> Result<PathBuf, String> {
    if let Some(path) = test_db_env() {
        return Ok(PathBuf::from(path));
    }
    let root = PathBuf::from(std::env::var_os("APPDATA").ok_or("无法定位 APPDATA")?);
    let target_dir = root.join("com.todo2.app");
    let target_db = target_dir.join("todo2.db");
    // 首次升级到 todo2 时，若新库尚未创建则自动复制旧版任务与设置文件。
    if !target_db.exists() {
        for (old_dir, old_name) in [("com.weldd2.app", "weldd2.db"), ("com.weldd.app", "weldd.db")] {
            let old_db = root.join(old_dir).join(old_name);
            if old_db.exists() {
                let _ = std::fs::create_dir_all(&target_dir);
                let _ = std::fs::copy(&old_db, &target_db);
                let old_settings = root.join(old_dir).join("settings.json");
                let new_settings = target_dir.join("settings.json");
                if old_settings.exists() && !new_settings.exists() {
                    let _ = std::fs::copy(&old_settings, &new_settings);
                }
                break;
            }
        }
    }
    Ok(target_db)
}

fn db() -> Result<Connection, String> {
    let path = database_path()?;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let conn = Connection::open(path).map_err(|e| e.to_string())?;
    conn.busy_timeout(std::time::Duration::from_secs(3)).map_err(|e| e.to_string())?;
    conn.execute_batch("PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS tasks (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, note TEXT DEFAULT '', status INTEGER NOT NULL DEFAULT 0, list TEXT NOT NULL DEFAULT 'today', date TEXT NOT NULL, remind_at INTEGER, remind_fired_at INTEGER, focus_minutes INTEGER NOT NULL DEFAULT 25, sort_order INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, completed_at INTEGER);").map_err(|e| e.to_string())?;
    Ok(conn)
}

fn now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as i64
}

fn date_of(ms: i64) -> Result<String, String> {
    let conn = db()?;
    conn.query_row("SELECT strftime('%Y-%m-%d', ?1 / 1000, 'unixepoch', 'localtime')", [ms], |r| r.get(0)).map_err(|e| e.to_string())
}

fn read_task(row: &rusqlite::Row<'_>) -> rusqlite::Result<Task> {
    Ok(Task { id: row.get(0)?, title: row.get(1)?, note: row.get(2)?, status: row.get(3)?, date: row.get(4)?, remind_at: row.get(5)?, remind_fired_at: row.get(6)?, sort_order: row.get(7)?, created_at: row.get(8)?, completed_at: row.get(9)? })
}

/// 读取及修改现有 SQLite 任务。
#[module]
pub struct Tasks;

#[module]
impl Tasks {
    /// 今天的任务。
    pub fn today() -> Result<Vec<Task>, String> {
        let conn = db()?;
        let today = date_of(now_ms())?;
        conn.execute("UPDATE tasks SET date=?1 WHERE status=0 AND date<?1", [&today]).map_err(|e| e.to_string())?;
        let mut stmt = conn.prepare("SELECT id,title,note,status,date,remind_at,remind_fired_at,sort_order,created_at,completed_at FROM tasks WHERE date=?1 ORDER BY status,sort_order,id").map_err(|e| e.to_string())?;
        let rows = stmt.query_map([today], read_task).map_err(|e| e.to_string())?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(|e| e.to_string())
    }

    /// 最近的历史任务。
    pub fn history() -> Result<Vec<Task>, String> {
        let conn = db()?;
        let mut stmt = conn.prepare("SELECT id,title,note,status,date,remind_at,remind_fired_at,sort_order,created_at,completed_at FROM tasks ORDER BY date DESC,sort_order,id LIMIT 200").map_err(|e| e.to_string())?;
        let rows = stmt.query_map([], read_task).map_err(|e| e.to_string())?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(|e| e.to_string())
    }

    /// 读取指定月份的历史任务。
    pub fn month(month: String) -> Result<Vec<Task>, String> {
        if month.len() != 7 || !month.as_bytes().iter().enumerate().all(|(index, byte)| index == 4 && *byte == b'-' || index != 4 && byte.is_ascii_digit()) {
            return Err("月份格式应为 YYYY-MM".into());
        }
        let conn = db()?;
        let mut stmt = conn.prepare("SELECT id,title,note,status,date,remind_at,remind_fired_at,sort_order,created_at,completed_at FROM tasks WHERE date LIKE ?1 ORDER BY date,sort_order,id").map_err(|e| e.to_string())?;
        let rows = stmt.query_map([format!("{month}%")], read_task).map_err(|e| e.to_string())?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(|e| e.to_string())
    }

    /// 取出新到期任务并标记已提醒，防止重复弹窗。
    pub fn take_due(missed: bool) -> Result<Vec<Task>, String> {
        let mut conn = db()?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let now = now_ms();
        let due = {
            let mut stmt = tx.prepare("SELECT id,title,note,status,date,remind_at,remind_fired_at,sort_order,created_at,completed_at FROM tasks WHERE status=0 AND remind_at<=?1 AND remind_fired_at IS NULL ORDER BY remind_at,id").map_err(|e| e.to_string())?;
            let rows = stmt.query_map([now], read_task).map_err(|e| e.to_string())?;
            rows.collect::<rusqlite::Result<Vec<_>>>().map_err(|e| e.to_string())?
        };
        for task in &due {
            tx.execute("UPDATE tasks SET remind_fired_at=?2 WHERE id=?1", params![task.id,now]).map_err(|e| e.to_string())?;
        }
        tx.commit().map_err(|e| e.to_string())?;
        if !due.is_empty() {
            webhook::notify(due.iter().map(|task| task.title.clone()).collect(), missed);
        }
        Ok(due)
    }

    /// 添加任务；提醒时间为毫秒时间戳。
    pub fn add(title: String, remind_at: Option<i64>) -> Result<(), String> {
        let title = title.trim();
        if title.is_empty() { return Err("任务标题不能为空".into()); }
        let date = date_of(remind_at.unwrap_or_else(now_ms))?;
        db()?.execute("INSERT INTO tasks (title,date,remind_at,created_at,sort_order) VALUES (?1,?2,?3,?4,COALESCE((SELECT MAX(sort_order)+1 FROM tasks WHERE date=?2),0))", params![title,date,remind_at,now_ms()]).map_err(|e| e.to_string())?;
        Ok(())
    }

    /// 设置完成状态。
    pub fn complete(id: i64, done: bool) -> Result<(), String> {
        db()?.execute("UPDATE tasks SET status=?2,completed_at=?3 WHERE id=?1", params![id, i64::from(done), if done { Some(now_ms()) } else { None }]).map_err(|e| e.to_string())?;
        Ok(())
    }

    /// 修改标题。
    pub fn rename(id: i64, title: String) -> Result<(), String> {
        let title = title.trim();
        if title.is_empty() { return Err("任务标题不能为空".into()); }
        db()?.execute("UPDATE tasks SET title=?2 WHERE id=?1", params![id,title]).map_err(|e| e.to_string())?;
        Ok(())
    }

    /// 保存富文本正文。
    pub fn set_note(id: i64, note: String) -> Result<(), String> {
        if note.len() > 8192 { return Err("正文过长".into()); }
        db()?.execute("UPDATE tasks SET note=?2 WHERE id=?1", params![id,note]).map_err(|e| e.to_string())?;
        Ok(())
    }

    /// 设置或清除提醒，设置时同步调整归属日。
    pub fn set_reminder(id: i64, remind_at: Option<i64>) -> Result<(), String> {
        let date = match remind_at { Some(value) => Some(date_of(value)?), None => None };
        db()?.execute("UPDATE tasks SET remind_at=?2,remind_fired_at=NULL,date=COALESCE(?3,date) WHERE id=?1", params![id,remind_at,date]).map_err(|e| e.to_string())?;
        Ok(())
    }

    /// 删除任务。
    pub fn remove(id: i64) -> Result<(), String> {
        db()?.execute("DELETE FROM tasks WHERE id=?1", [id]).map_err(|e| e.to_string())?;
        Ok(())
    }
}
