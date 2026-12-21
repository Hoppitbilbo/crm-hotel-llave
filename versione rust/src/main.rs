//! Llave — gestionale per hotel a ore e centri massaggi (Perù).
//! Un solo binario: API + interfaccia web incorporata + SQLite.

mod auth;
mod cash;
mod cleaning;
mod crypto;
mod db;
mod dni;
mod pos;
mod report;
mod rooms;
mod streaming;
mod sunat;
mod util;
mod web;

use axum::{
    routing::{get, post},
    Router,
};
use std::sync::{Arc, Mutex};

pub struct AppState {
    pub db: Mutex<rusqlite::Connection>,
    pub key: crypto::Key,
    pub pse: Box<dyn sunat::Pse + Send + Sync>,
    pub http: reqwest::Client,
    /// token de Decolecta para consultar RENIEC (variable DECOLECTA_TOKEN)
    pub decolecta: Option<String>,
}

pub type St = Arc<AppState>;

#[tokio::main]
async fn main() {
    let db_path = std::env::var("LLAVE_DB").unwrap_or_else(|_| "llave.db".into());
    let addr = std::env::var("LLAVE_ADDR").unwrap_or_else(|_| "0.0.0.0:8080".into());
    let key_path = std::env::var("LLAVE_KEY_FILE").unwrap_or_else(|_| "llave.key".into());

    let conn = rusqlite::Connection::open(&db_path).expect("no se pudo abrir la base de datos");
    db::migrate(&conn).expect("migración fallida");
    let key = crypto::Key::load_or_create(&key_path);
    if db::is_empty(&conn) {
        db::seed(&conn).expect("seed fallido");
        if std::env::var("LLAVE_DEMO").map(|v| v == "1").unwrap_or(false) {
            db::seed_demo(&conn, &key).expect("demo fallida");
        }
        println!("Base nueva creada. PIN: admin 1234 · recepción 1111 · limpieza 2222 / 3333");
    }

    let state: St = Arc::new(AppState {
        db: Mutex::new(conn),
        key,
        pse: Box::new(sunat::MockPse),
        http: reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(8))
            .build()
            .expect("cliente HTTP"),
        decolecta: std::env::var("DECOLECTA_TOKEN").ok().filter(|t| !t.trim().is_empty()),
    });

    sunat::spawn_worker(state.clone());

    let api = Router::new()
        .route("/login", post(auth::login))
        .route("/logout", post(auth::logout))
        .route("/me", get(auth::me))
        // tablero y turnos
        .route("/board", get(rooms::board))
        .route("/rooms/{id}/checkin", post(rooms::checkin))
        .route("/rooms/{id}/charge", post(rooms::charge))
        .route("/rooms/{id}/quote", get(rooms::quote))
        .route("/rooms/{id}/checkout", post(rooms::checkout))
        .route("/rooms/{id}/block", post(rooms::block))
        .route("/rooms/{id}/unblock", post(rooms::unblock))
        // caja y POS
        .route("/cash", get(cash::current))
        .route("/cash/open", post(cash::open))
        .route("/cash/close", post(cash::close))
        .route("/products", get(pos::list).post(pos::upsert))
        .route("/products/{id}/stock", post(pos::adjust_stock))
        .route("/sales/direct", post(pos::direct_sale))
        // SUNAT
        .route("/receipts", get(sunat::list))
        .route("/receipts/{id}", get(sunat::detail))
        .route("/receipts/{id}/void", post(sunat::void))
        .route("/settings/pse", post(sunat::set_pse_online))
        // limpieza
        .route("/cleaning/queue", get(cleaning::queue))
        .route("/cleaning/start", post(cleaning::start))
        .route("/cleaning/orphan", post(cleaning::orphan))
        .route("/cleaning/{id}", get(cleaning::detail))
        .route("/cleaning/{id}/photo", post(cleaning::photo))
        .route("/cleaning/{id}/finish", post(cleaning::finish))
        .route("/photos/{id}", get(cleaning::get_photo))
        .route("/incidents", get(cleaning::incidents))
        .route("/incidents/{id}/resolve", post(cleaning::resolve_incident))
        // streaming
        .route("/streaming", get(streaming::list).post(streaming::upsert))
        .route("/streaming/{id}/secret", get(streaming::secret))
        // reportes
        .route("/report/today", get(report::today))
        .route("/dni", get(dni::lookup))
        .route("/audit", get(report::audit_log));

    let app = Router::new()
        .nest("/api", api)
        .route("/", get(web::login_page))
        .route("/recepcion", get(web::reception_page))
        .route("/limpieza", get(web::cleaning_page))
        .route("/static/{*file}", get(web::asset))
        .layer(axum::extract::DefaultBodyLimit::max(4 * 1024 * 1024))
        .with_state(state);

    let listener = tokio::net::TcpListener::bind(&addr).await.expect("puerto ocupado");
    println!("Llave escuchando en http://{addr}");
    axum::serve(listener, app).await.unwrap();
}
