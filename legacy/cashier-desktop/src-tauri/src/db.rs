//! Local SQLite database of the till (one file in the app data folder).
//! The UI runs all business logic and talks to SQLite through these commands.

use rusqlite::types::{Value as SqlValue, ValueRef};
use rusqlite::{params_from_iter, Connection};
use serde_json::{Map, Number, Value};
use std::sync::Mutex;
use tauri::{AppHandle, Manager};

pub struct Db(pub Mutex<Option<Connection>>);

pub fn open(app: &AppHandle) -> Result<Connection, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let conn = Connection::open(dir.join("ikkidost.db")).map_err(|e| e.to_string())?;
    conn.execute_batch(
        "PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;",
    )
    .map_err(|e| e.to_string())?;
    Ok(conn)
}

fn to_sql(v: &Value) -> SqlValue {
    match v {
        Value::Null => SqlValue::Null,
        Value::Bool(b) => SqlValue::Integer(*b as i64),
        Value::Number(n) => n
            .as_i64()
            .map(SqlValue::Integer)
            .unwrap_or_else(|| SqlValue::Real(n.as_f64().unwrap_or(0.0))),
        Value::String(s) => SqlValue::Text(s.clone()),
        other => SqlValue::Text(other.to_string()),
    }
}

fn from_sql(v: ValueRef) -> Value {
    match v {
        ValueRef::Null => Value::Null,
        ValueRef::Integer(i) => Value::Number(i.into()),
        ValueRef::Real(f) => Number::from_f64(f).map(Value::Number).unwrap_or(Value::Null),
        ValueRef::Text(t) => Value::String(String::from_utf8_lossy(t).into_owned()),
        ValueRef::Blob(_) => Value::Null,
    }
}

fn with_conn<T>(app: &AppHandle, f: impl FnOnce(&Connection) -> Result<T, String>) -> Result<T, String> {
    let state = app.state::<Db>();
    let mut guard = state.0.lock().map_err(|e| e.to_string())?;
    if guard.is_none() {
        *guard = Some(open(app)?);
    }
    f(guard.as_ref().unwrap())
}

/// Runs a SELECT and returns rows as JSON objects.
#[tauri::command]
pub fn db_select(app: AppHandle, sql: String, params: Vec<Value>) -> Result<Vec<Map<String, Value>>, String> {
    with_conn(&app, |c| {
        let mut stmt = c.prepare_cached(&sql).map_err(|e| format!("{e} — {sql}"))?;
        let names: Vec<String> = stmt.column_names().iter().map(|s| s.to_string()).collect();
        let mut rows = stmt.query(params_from_iter(params.iter().map(to_sql))).map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        while let Some(row) = rows.next().map_err(|e| e.to_string())? {
            let mut obj = Map::new();
            for (i, n) in names.iter().enumerate() {
                obj.insert(n.clone(), from_sql(row.get_ref(i).map_err(|e| e.to_string())?));
            }
            out.push(obj);
        }
        Ok(out)
    })
}

/// Runs INSERT/UPDATE/DELETE (or BEGIN/COMMIT/ROLLBACK); returns changed rows.
#[tauri::command]
pub fn db_execute(app: AppHandle, sql: String, params: Vec<Value>) -> Result<usize, String> {
    with_conn(&app, |c| {
        let mut stmt = c.prepare_cached(&sql).map_err(|e| format!("{e} — {sql}"))?;
        stmt.execute(params_from_iter(params.iter().map(to_sql))).map_err(|e| e.to_string())
    })
}

/// Runs several statements (schema migrations).
#[tauri::command]
pub fn db_batch(app: AppHandle, sql: String) -> Result<(), String> {
    with_conn(&app, |c| c.execute_batch(&sql).map_err(|e| e.to_string()))
}
