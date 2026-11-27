// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod ai;
mod bridge;
mod stats;

use bridge::events::{
    do_send_connection_status, listen_bluetooth, listen_connect_elm, listen_decode_vin,
    listen_send_ports,
};
use obdium::{
    vin::{vpic_db_path, APP_DATA_DIR},
    OBD,
};
use stats::{
    critical_frequency_calls, custom_pid_calls, frequent_calls, high_frequency_calls,
    less_frequent_calls, once_calls, oxygen_sensors,
};

use std::{
    fs::File,
    io::{copy, BufReader, BufWriter, Error},
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    thread::sleep,
    time::Duration,
};
use tauri::{async_runtime::spawn, Emitter, Listener, Manager, WebviewWindow};

use crate::bridge::{events::listen_track_custom_pid, FrontendNotification};

use xz2::read::XzDecoder;

/// Loads the `vpic.sqlite` file by decoding the
/// `vpic.sqlite.xz` file.
///
/// This alternative was created to avoid having to break the bank
/// paying for Git LFS to store a single, static 1.3GB file.
///
/// The VPIC sqlite database is critical for receiving information from a VIN
/// in the VIN decoder.
fn try_load_vpic_database(
    window: &Arc<WebviewWindow>,
    db_path: PathBuf,
    xz_candidates: Vec<PathBuf>,
) -> Result<(), Error> {
    const EXPECTED_VPIC_SQLITE_FILE_SIZE_BYTES: u64 = 1453146112;

    if let Ok(metadata) = std::fs::metadata(&db_path) {
        if metadata.len() == EXPECTED_VPIC_SQLITE_FILE_SIZE_BYTES {
            println!("[LOAD_VPIC_DATABASE] `vpic.sqlite` already loaded.");
            return Ok(());
        }
    }

    // The packaged app keeps the archive in its resource folder; a build run
    // straight from the source tree keeps it in backend/data.
    let Some(xz_path) = xz_candidates.into_iter().find(|p| p.is_file()) else {
        println!("[LOAD_VPIC_DATABASE] `vpic.sqlite.xz` not found; VIN decoding unavailable.");
        let _ = window.emit("display-notification", FrontendNotification {
            title: "VIN Decoder Database",
            description: "The VIN database file (vpic.sqlite.xz) is missing, so VIN decoding is unavailable."
        });
        return Ok(());
    };

    println!(
        "[LOAD_VPIC_DATABASE] Loading `vpic.sqlite` - decompressing data from {}",
        xz_path.display()
    );
    let _ = window.emit("display-notification", FrontendNotification {
        title: "VIN Decoder Database",
        description: "Unpacking the VIN database (1.4 GB) for the first and only time. This takes a few minutes; the rest of the app works meanwhile."
    });

    // Write to a temporary file and rename at the end, so an interrupted
    // run never leaves a half-written database behind.
    let part_path = db_path.with_extension("sqlite.part");
    let result = (|| -> Result<u64, Error> {
        let input = File::open(&xz_path)?;
        let output = File::create(&part_path)?;
        let mut decompressor = XzDecoder::new(BufReader::new(input));
        let mut writer = BufWriter::new(output);
        let written = copy(&mut decompressor, &mut writer)?;
        writer.into_inner().map_err(|e| e.into_error())?.sync_all()?;
        Ok(written)
    })();

    match result {
        Ok(written) if written == EXPECTED_VPIC_SQLITE_FILE_SIZE_BYTES => {
            std::fs::rename(&part_path, &db_path)?;
            println!("[LOAD_VPIC_DATABASE] Successfully decompressed and loaded `vpic.sqlite.xz` into `vpic.sqlite`");
            let _ = window.emit("display-notification", FrontendNotification {
                title: "VIN Decoder Database",
                description: "VIN database ready - you can now decode VINs."
            });
        }
        other => {
            let _ = std::fs::remove_file(&part_path);
            println!("[LOAD_VPIC_DATABASE] failed: {other:?}");
            let _ = window.emit("display-notification", FrontendNotification {
                title: "VIN Decoder Database",
                description: "Unpacking the VIN database failed - VIN decoding may not work. Restart the app to try again."
            });
        }
    }

    Ok(())
}

fn track_data(window: &Arc<WebviewWindow>, obd: &Arc<Mutex<OBD>>) {
    critical_frequency_calls(window, obd);
    high_frequency_calls(window, obd);
    frequent_calls(window, obd);
    less_frequent_calls(window, obd);
    oxygen_sensors(window, obd);
    once_calls(window, obd);
    custom_pid_calls(window, obd);
}

fn connect_obd(window: &WebviewWindow, port: String, baud_rate: u32, protocol: u8) -> Option<OBD> {
    // Try to connect obd
    let mut obd = OBD::new();

    match obd.connect(&port, baud_rate, protocol) {
        Ok(()) => {
            let band = obd.serial_port_baud_rate().unwrap_or_default();
            let port = obd.serial_port_name().unwrap_or_default();

            let message = if obdium::bluetooth::is_bluetooth_port(&port) {
                format!("Connected to {port}")
            } else {
                format!("Connected to port {port} on {band} baud")
            };
            do_send_connection_status(window, &obd, message, true);

            Some(obd)
        }
        Err(error) => {
            do_send_connection_status(
                window,
                &obd,
                format!("Failed to connect. Error: {error}"),
                false,
            );

            None
        }
    }
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_shell::init())
        .setup(|app| {
            let window = app.get_webview_window("main").unwrap();
            let frontend_ready = Arc::new(AtomicBool::new(false));

            // load app data dir for the first time
            let app_data_dir = app.path().app_data_dir()?;
            APP_DATA_DIR.get_or_init(|| app_data_dir.clone());
            std::fs::create_dir_all(&app_data_dir)?;
            let db_path = vpic_db_path().unwrap();
            let mut xz_candidates: Vec<PathBuf> = Vec::new();
            if let Ok(p) = app
                .path()
                .resolve("data/vpic.sqlite.xz", tauri::path::BaseDirectory::Resource)
            {
                xz_candidates.push(p);
            }
            if let Ok(exe) = std::env::current_exe() {
                if let Some(dir) = exe.parent() {
                    xz_candidates.push(dir.join("data/vpic.sqlite.xz"));
                    // target/release/obdium -> backend/data
                    xz_candidates.push(dir.join("../../data/vpic.sqlite.xz"));
                }
            }
            xz_candidates.push(PathBuf::from("data/vpic.sqlite.xz"));
            xz_candidates.push(PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/data/vpic.sqlite.xz")));

            spawn(async move {
                // Detect when the frontend is loaded
                let frontend_ready_listener = Arc::clone(&frontend_ready);
                window.listen("frontend-loaded", move |_| {
                    frontend_ready_listener.store(true, Ordering::SeqCst);
                });

                let window_arc = Arc::new(window);

                while !frontend_ready.load(Ordering::SeqCst) {
                    sleep(Duration::from_millis(100));
                }

                listen_decode_vin(&window_arc);
                listen_send_ports(&window_arc);
                listen_track_custom_pid(&window_arc);
                listen_connect_elm(&window_arc);
                listen_bluetooth(&window_arc);
                ai::listen_ai(&window_arc);

                sleep(Duration::from_secs(1));

                // load vpic database on its own thread: unpacking takes
                // minutes and must not tie up the async runtime
                let window_vpic = Arc::clone(&window_arc);
                std::thread::spawn(move || {
                    let _ = try_load_vpic_database(&window_vpic, db_path, xz_candidates);
                });
            });

            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
