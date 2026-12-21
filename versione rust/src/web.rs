//! Interfaz incorporada en el binario: funciona sin internet, sin CDN.

use axum::{
    extract::Path,
    http::{header, StatusCode},
    response::{Html, IntoResponse, Response},
};

pub async fn login_page() -> Html<&'static str> {
    Html(include_str!("../web/login.html"))
}
pub async fn reception_page() -> Html<&'static str> {
    Html(include_str!("../web/recepcion.html"))
}
pub async fn cleaning_page() -> Html<&'static str> {
    Html(include_str!("../web/limpieza.html"))
}

macro_rules! assets {
    ($($name:literal => $mime:literal),* $(,)?) => {
        fn lookup(name: &str) -> Option<(&'static [u8], &'static str)> {
            match name {
                $($name => Some((include_bytes!(concat!("../web/", $name)), $mime)),)*
                _ => None,
            }
        }
    };
}

assets! {
    "base.css" => "text/css; charset=utf-8",
    "recepcion.css" => "text/css; charset=utf-8",
    "limpieza.css" => "text/css; charset=utf-8",
    "common.js" => "text/javascript; charset=utf-8",
    "recepcion.js" => "text/javascript; charset=utf-8",
    "limpieza.js" => "text/javascript; charset=utf-8",
    "fonts/arimo-latin-400-normal.woff2" => "font/woff2",
    "fonts/arimo-latin-700-normal.woff2" => "font/woff2",
}

pub async fn asset(Path(file): Path<String>) -> Response {
    match lookup(&file) {
        Some((bytes, mime)) => ([(header::CONTENT_TYPE, mime), (header::CACHE_CONTROL, "public, max-age=3600")], bytes).into_response(),
        None => (StatusCode::NOT_FOUND, "no encontrado").into_response(),
    }
}
