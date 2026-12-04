//! 胶囊留在 Windows 客户区接收右键，左键拖动仍交给系统移动循环。

use nsh_core::prelude::*;

/// Windows 主窗口指针状态，用于补齐捕获释放或模态菜单后缺失的离开事件。
#[derive(Clone, JsObject)]
pub struct PointerState {
    pub x: i32,
    pub y: i32,
    pub inside: bool,
    pub pressed: bool,
}

/// Windows 岛窗口的原生拖动与指针查询。
#[module]
pub struct IslandInput;

#[module]
impl IslandInput {
    /// 胶囊收到拖动手势后，将主键捕获交给系统移动循环。
    pub fn begin_drag() -> bool {
        #[cfg(windows)]
        {
            use windows_sys::Win32::Foundation::POINT;
            use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON, VK_RBUTTON};
            use windows_sys::Win32::UI::WindowsAndMessaging::*;

            let Some(info) = gui_info() else { return false };
            let hwnd = info.hwndCapture;
            if hwnd.is_null() || hwnd != info.hwndActive {
                return false;
            }
            let mut cursor = POINT::default();
            // 捕获窗口属于本进程。先将客户区按压取消，再进入原生移动循环。
            unsafe {
                let primary = if GetSystemMetrics(SM_SWAPBUTTON) == 0 { VK_LBUTTON } else { VK_RBUTTON };
                if GetAsyncKeyState(primary.into()) >= 0 || GetCursorPos(&mut cursor) == 0 {
                    return false;
                }
                let position = (cursor.x as u16 as u32 | ((cursor.y as u16 as u32) << 16)) as isize;
                PostMessageW(hwnd, WM_CANCELMODE, 0, 0) != 0
                    && PostMessageW(hwnd, WM_SYSCOMMAND, (SC_MOVE | HTCAPTION) as usize, position) != 0
            }
        }
        #[cfg(not(windows))]
        false
    }

    /// 移动期间延后收展，避免打断系统拖动或贴边。
    pub fn is_moving() -> bool {
        #[cfg(windows)]
        {
            use windows_sys::Win32::UI::WindowsAndMessaging::GUI_INMOVESIZE;
            gui_info().is_some_and(|info| info.flags & GUI_INMOVESIZE != 0)
        }
        #[cfg(not(windows))]
        false
    }

    /// 查询物理指针是否仍在岛主窗口矩形内，以及鼠标键是否处于按下状态。
    pub fn pointer_state() -> Option<PointerState> {
        #[cfg(windows)]
        {
            use windows_sys::Win32::Foundation::{POINT, RECT};
            use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON, VK_RBUTTON};
            use windows_sys::Win32::UI::WindowsAndMessaging::{GetCursorPos, GetWindowRect, IsWindowVisible};

            let hwnd = main_island_hwnd()?;
            let mut cursor = POINT::default();
            let mut rect = RECT::default();
            unsafe {
                if IsWindowVisible(hwnd) == 0 || GetCursorPos(&mut cursor) == 0 || GetWindowRect(hwnd, &mut rect) == 0 {
                    return None;
                }
                let pressed = GetAsyncKeyState(VK_LBUTTON.into()) < 0 || GetAsyncKeyState(VK_RBUTTON.into()) < 0;
                let inside = cursor.x >= rect.left
                    && cursor.x < rect.right
                    && cursor.y >= rect.top
                    && cursor.y < rect.bottom;
                Some(PointerState { x: cursor.x, y: cursor.y, inside, pressed })
            }
        }
        #[cfg(not(windows))]
        None
    }
}

#[cfg(windows)]
fn main_island_hwnd() -> Option<windows_sys::Win32::Foundation::HWND> {
    use std::sync::atomic::{AtomicIsize, Ordering};
    use windows_sys::core::BOOL;
    use windows_sys::Win32::Foundation::{HWND, LPARAM};
    use windows_sys::Win32::UI::WindowsAndMessaging::*;

    static CACHED: AtomicIsize = AtomicIsize::new(0);

    unsafe fn is_main_island(hwnd: HWND) -> bool {
        if hwnd.is_null() || unsafe { IsWindow(hwnd) } == 0 {
            return false;
        }
        let mut pid = 0;
        unsafe { GetWindowThreadProcessId(hwnd, &mut pid) };
        if pid != std::process::id() {
            return false;
        }
        let mut buf = [0u16; 32];
        let len = unsafe { GetWindowTextW(hwnd, buf.as_mut_ptr(), buf.len() as i32) };
        len > 0 && String::from_utf16_lossy(&buf[..len as usize]) == "todo2"
    }

    let cached = CACHED.load(Ordering::Relaxed) as HWND;
    if unsafe { is_main_island(cached) } {
        return Some(cached);
    }

    unsafe extern "system" fn visit(hwnd: HWND, lparam: LPARAM) -> BOOL {
        if unsafe { is_main_island(hwnd) } && unsafe { IsWindowVisible(hwnd) } != 0 {
            let slot = unsafe { &*(lparam as *const AtomicIsize) };
            slot.store(hwnd as isize, Ordering::Relaxed);
            return 0;
        }
        1
    }

    CACHED.store(0, Ordering::Relaxed);
    unsafe { EnumWindows(Some(visit), &raw const CACHED as LPARAM) };
    let found = CACHED.load(Ordering::Relaxed) as HWND;
    (!found.is_null()).then_some(found)
}

#[cfg(windows)]
fn gui_info() -> Option<windows_sys::Win32::UI::WindowsAndMessaging::GUITHREADINFO> {
    use windows_sys::Win32::UI::WindowsAndMessaging::*;

    let mut info = GUITHREADINFO { cbSize: std::mem::size_of::<GUITHREADINFO>() as u32, ..Default::default() };
    let mut pid = 0;
    // 只读查询前台线程，避免对其他进程的窗口发起操作。
    unsafe {
        if GetGUIThreadInfo(0, &mut info) == 0 || info.hwndActive.is_null() {
            return None;
        }
        GetWindowThreadProcessId(info.hwndActive, &mut pid);
    }
    (pid == std::process::id()).then_some(info)
}
