use std::ffi::{CString, c_char};
use std::fs::{self, File};
use std::io::Read;
use std::path::Path;
use std::process::ExitCode;

// The adapter borrows all arguments for one synchronous call, emits JSON on
// success, or reports the framework diagnostic on stderr and returns false.
unsafe extern "C" {
    fn apple_capabilities() -> bool;
    fn apple_inspect(input: *const c_char) -> bool;
    fn apple_frame(input: *const c_char, time_us: i64, width: u32, output: *const c_char) -> bool;
    fn apple_ocr(png: *const u8, len: usize) -> bool;
}

const USAGE: &str = "Expected capabilities | inspect INPUT | frame INPUT TIME_US WIDTH OUTPUT.jpg | ocr INPUT.png eng";
const MAX_PNG: u64 = 26_214_400; // worker_protocol.v1.json
const MAX_PIXELS: u64 = 8_294_400;

fn absolute(path: &str) -> Result<CString, String> {
    if !Path::new(path).is_absolute() || path.chars().any(char::is_control) {
        return Err("Expected an absolute local path".into());
    }
    CString::new(path).map_err(|e| e.to_string())
}

fn input(path: &str) -> Result<CString, String> {
    let name = absolute(path)?;
    if !fs::symlink_metadata(path)
        .map_err(|e| e.to_string())?
        .is_file()
    {
        return Err("Expected a regular input file".into());
    }
    Ok(name)
}

fn png(path: &str) -> Result<Vec<u8>, String> {
    input(path)?;
    let mut bytes = Vec::new();
    File::open(path)
        .and_then(|file| file.take(MAX_PNG + 1).read_to_end(&mut bytes))
        .map_err(|e| e.to_string())?;
    if bytes.len() as u64 > MAX_PNG
        || bytes.len() < 33
        || !bytes.starts_with(b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR")
        || !bytes.ends_with(b"\0\0\0\0IEND\xaeB\x60\x82")
    {
        return Err("Expected a bounded PNG subtitle frame".into());
    }
    let width = u32::from_be_bytes(bytes[16..20].try_into().unwrap());
    let height = u32::from_be_bytes(bytes[20..24].try_into().unwrap());
    if !(1..=MAX_PIXELS).contains(&(u64::from(width) * u64::from(height))) {
        return Err("Invalid OCR frame dimensions".into());
    }
    Ok(bytes)
}

fn run(args: &[String]) -> Result<bool, String> {
    match args {
        [op] if op == "capabilities" => Ok(unsafe { apple_capabilities() }),
        [op, path] if op == "inspect" => {
            let source = input(path)?;
            Ok(unsafe { apple_inspect(source.as_ptr()) })
        }
        [op, path, time, width, output] if op == "frame" => {
            let source = input(path)?;
            let destination = absolute(output)?;
            let time = time.parse::<i64>().map_err(|_| "Invalid time")?;
            let width = width.parse::<u32>().map_err(|_| "Invalid width")?;
            if !(0..=9_007_199_254_740_991).contains(&time)
                || !(1..=4096).contains(&width)
                || !output.ends_with(".jpg")
            {
                return Err(
                    "Expected nonnegative microseconds, width 1..4096 and a .jpg output".into(),
                );
            }
            Ok(unsafe { apple_frame(source.as_ptr(), time, width, destination.as_ptr()) })
        }
        [op, path, lang] if op == "ocr" && lang == "eng" => {
            let bytes = png(path)?;
            Ok(unsafe { apple_ocr(bytes.as_ptr(), bytes.len()) })
        }
        _ => Err(USAGE.into()),
    }
}

fn main() -> ExitCode {
    let args = std::env::args_os()
        .skip(1)
        .map(|s| s.into_string())
        .collect::<Result<Vec<_>, _>>();
    match args
        .map_err(|_| "Expected UTF-8 arguments".to_string())
        .and_then(|args| run(&args))
    {
        Ok(true) => ExitCode::SUCCESS,
        Ok(false) => ExitCode::FAILURE,
        Err(error) => {
            eprintln!("{error}");
            ExitCode::from(2)
        }
    }
}
