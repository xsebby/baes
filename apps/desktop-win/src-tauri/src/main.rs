// No console window behind the app on Windows release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

//! bæs for Windows: the web player in a native window (WebView2), plus what a
//! browser tab can't do: Discord Rich Presence, living in the tray when
//! closed, and opening at login. Mirrors apps/desktop (the Mac app).

mod discord;

use std::path::PathBuf;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, State, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt};
use tauri_plugin_opener::OpenerExt;

use discord::{NowPlaying, Presence};

/// Application ID from discord.com/developers (not a secret). Its name is what
/// Discord shows after "Listening to"; the image is the song's cover.
const DISCORD_CLIENT_ID: &str = "1565138664474808350";
const DEFAULT_URL: &str = "https://music.sebby.dev/app";
/// Passed by the login item so the app starts in the tray.
const HIDDEN_ARG: &str = "--hidden";

/// The only bridge into the page: it can report what's playing, nothing else.
/// Same shape as the Mac app's preload (apps/desktop/preload.cjs).
const BRIDGE: &str = r#"
(() => {
  const invoke = (cmd, args) => window.__TAURI_INTERNALS__.invoke(cmd, args).catch(() => {});
  window.baesDesktop = { setNowPlaying: (np) => invoke('now_playing', { np: np ?? null }) };
})();
"#;

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct Settings {
    discord: bool,
    open_at_login: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Settings { discord: true, open_at_login: true }
    }
}

struct AppState {
    settings: Mutex<Settings>,
    presence: Presence,
    app_url: Url,
}

fn settings_path(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_config_dir().ok().map(|d| d.join("settings.json"))
}

fn load_settings(app: &AppHandle) -> Settings {
    settings_path(app)
        .and_then(|p| std::fs::read(p).ok())
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

fn save_settings(app: &AppHandle, s: &Settings) {
    if let Some(p) = settings_path(app) {
        if let Some(dir) = p.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        let _ = std::fs::write(p, serde_json::to_vec_pretty(s).unwrap_or_default());
    }
}

/// Same site as the app (scheme, host and port).
fn same_origin(a: &Url, b: &Url) -> bool {
    a.scheme() == b.scheme() && a.host_str() == b.host_str() && a.port_or_known_default() == b.port_or_known_default()
}

#[tauri::command]
fn now_playing(webview: tauri::Webview, state: State<'_, AppState>, np: Option<NowPlaying>) {
    if cfg!(debug_assertions) {
        eprintln!("now_playing from {:?}: {:?}", webview.url().map(|u| u.to_string()), np.as_ref().map(|n| &n.title));
    }
    // Only the bæs page may set presence.
    match webview.url() {
        Ok(url) if same_origin(&url, &state.app_url) => {}
        _ => return,
    }
    if !state.settings.lock().unwrap().discord {
        return;
    }
    state.presence.set(np.as_ref().map(discord::to_activity));
}

fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

fn create_window(app: &AppHandle, url: Url, visible: bool) -> tauri::Result<WebviewWindow> {
    let app_url = url.clone();
    let opener = app.clone();
    WebviewWindowBuilder::new(app, "main", WebviewUrl::External(url))
        .title("bæs")
        .inner_size(1240.0, 800.0)
        .min_inner_size(720.0, 480.0)
        .background_color(tauri::window::Color(11, 11, 15, 255))
        .visible(visible)
        .initialization_script(BRIDGE)
        // Keep the window on bæs; other sites (e.g. open.spotify.com) open in the browser.
        .on_navigation(move |to| {
            if same_origin(to, &app_url) || to.scheme() == "tauri" || to.scheme() == "about" {
                return true;
            }
            let _ = opener.opener().open_url(to.as_str(), None::<&str>);
            false
        })
        .build()
}

fn build_tray(app: &AppHandle) -> tauri::Result<()> {
    let s = app.state::<AppState>().settings.lock().unwrap().clone();
    let show = MenuItem::with_id(app, "show", "Show bæs", true, None::<&str>)?;
    let discord = CheckMenuItem::with_id(
        app,
        "discord",
        "Show what I'm playing in Discord",
        true,
        s.discord,
        None::<&str>,
    )?;
    let login = CheckMenuItem::with_id(app, "login", "Open at login", true, s.open_at_login, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit bæs", true, None::<&str>)?;
    let menu = Menu::with_items(
        app,
        &[
            &show,
            &PredefinedMenuItem::separator(app)?,
            &discord,
            &login,
            &PredefinedMenuItem::separator(app)?,
            &quit,
        ],
    )?;
    let discord_item = discord.clone();
    let login_item = login.clone();
    TrayIconBuilder::with_id("main")
        .icon(app.default_window_icon().cloned().expect("bundled icon"))
        .tooltip("bæs")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(move |app, event| {
            let state = app.state::<AppState>();
            match event.id().as_ref() {
                "show" => show_main(app),
                "discord" => {
                    let mut s = state.settings.lock().unwrap();
                    s.discord = !s.discord;
                    let _ = discord_item.set_checked(s.discord);
                    if !s.discord {
                        state.presence.set(None);
                    }
                    save_settings(app, &s);
                }
                "login" => {
                    let mut s = state.settings.lock().unwrap();
                    s.open_at_login = !s.open_at_login;
                    let _ = login_item.set_checked(s.open_at_login);
                    apply_login_item(app, s.open_at_login);
                    save_settings(app, &s);
                }
                "quit" => {
                    state.presence.set(None);
                    app.exit(0);
                }
                _ => {}
            }
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                show_main(tray.app_handle());
            }
        })
        .build(app)?;
    Ok(())
}

fn apply_login_item(app: &AppHandle, on: bool) {
    // Only the installed app: a dev run would register the dev binary.
    if cfg!(debug_assertions) {
        return;
    }
    let launcher = app.autolaunch();
    let _ = if on { launcher.enable() } else { launcher.disable() };
}

fn main() {
    // BAES_URL points a dev build at a local server.
    let app_url: Url = std::env::var("BAES_URL")
        .ok()
        .and_then(|u| u.parse().ok())
        .unwrap_or_else(|| DEFAULT_URL.parse().unwrap());
    let start_hidden = std::env::args().any(|a| a == HIDDEN_ARG);

    tauri::Builder::default()
        // A second launch (Start menu, shortcut) just brings this one forward.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| show_main(app)))
        .plugin(tauri_plugin_autostart::init(MacosLauncher::LaunchAgent, Some(vec![HIDDEN_ARG])))
        .plugin(tauri_plugin_opener::init())
        .manage(AppState {
            settings: Mutex::new(Settings::default()),
            presence: Presence::start(DISCORD_CLIENT_ID),
            app_url: app_url.clone(),
        })
        .invoke_handler(tauri::generate_handler![now_playing])
        .setup(move |app| {
            let handle = app.handle().clone();
            let settings = load_settings(&handle);
            // Kept in sync with the setting each launch (it can also be
            // switched off in Task Manager → Startup apps).
            apply_login_item(&handle, settings.open_at_login);
            *app.state::<AppState>().settings.lock().unwrap() = settings;
            create_window(&handle, app_url.clone(), !start_hidden)?;
            build_tray(&handle)?;
            Ok(())
        })
        // Like Spotify: closing the window hides it to the tray; music and
        // presence keep going. Quit from the tray menu.
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running bæs");
}
