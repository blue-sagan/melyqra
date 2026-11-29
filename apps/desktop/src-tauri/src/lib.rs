// Melyqra Pay desktop shell.
//
// The window opens the bundled launcher page (www/index.html), which checks the
// connection and then loads https://melyqra.melyqratech.site/app. No commands
// are exposed to web content, no secrets are bundled and nothing about
// payments is stored by the app itself.
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .run(tauri::generate_context!())
        .expect("error while running Melyqra Pay");
}
