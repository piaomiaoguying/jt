#!/usr/bin/env bash
# 检测 macOS 是否处于锁屏状态。
# 退出码：0 = 已锁屏；1 = 未锁屏；2 = 无法判断（按未锁屏处理，走正常截图路径）
#
# 原理：锁屏后 WindowServer 停止为普通进程产出新的 IOSurface 帧，
# Chromium 的 Page.captureScreenshot 会无限挂起（10s/60s/150s 均无响应），
# 而 Page.printToPDF / DOM 读写 / JS 求值完全正常。故必须先判断再选路径。

set -u

# 方式一：ioreg（无需任何权限、无需 Python 依赖）
if command -v ioreg >/dev/null 2>&1; then
  if ioreg -n Root -d1 -a 2>/dev/null | grep -A1 -i "CGSSessionScreenIsLocked" | grep -qi "<true/>"; then
    echo "LOCKED"; exit 0
  fi
  # ioreg 可读且明确没有锁屏标志 → 未锁屏
  if ioreg -n Root -d1 2>/dev/null | grep -qi "kCGSSessionOnConsoleKey.*Yes"; then
    echo "UNLOCKED"; exit 1
  fi
fi

# 方式二：CoreGraphics 会话字典（ioreg 不可用时的兜底）
if command -v python3 >/dev/null 2>&1; then
  OUT=$(python3 - <<'PY' 2>/dev/null
import ctypes
try:
    cg = ctypes.CDLL('/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics')
    cf = ctypes.CDLL('/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation')
    cg.CGSessionCopyCurrentDictionary.restype = ctypes.c_void_p
    d = cg.CGSessionCopyCurrentDictionary()
    if not d:
        print('UNKNOWN'); raise SystemExit
    # 用 CFStringCreateWithCString 查 key 是否存在
    cf.CFStringCreateWithCString.restype = ctypes.c_void_p
    cf.CFStringCreateWithCString.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_uint32]
    key = cf.CFStringCreateWithCString(None, b'CGSSessionScreenIsLocked', 0x08000100)
    cf.CFDictionaryGetValue.restype = ctypes.c_void_p
    cf.CFDictionaryGetValue.argtypes = [ctypes.c_void_p, ctypes.c_void_p]
    val = cf.CFDictionaryGetValue(ctypes.c_void_p(d), ctypes.c_void_p(key))
    if val:
        cf.CFBooleanGetValue.restype = ctypes.c_bool
        cf.CFBooleanGetValue.argtypes = [ctypes.c_void_p]
        print('LOCKED' if cf.CFBooleanGetValue(ctypes.c_void_p(val)) else 'UNLOCKED')
    else:
        print('UNLOCKED')
except Exception:
    print('UNKNOWN')
PY
)
  case "$OUT" in
    LOCKED)   echo "LOCKED";   exit 0 ;;
    UNLOCKED) echo "UNLOCKED"; exit 1 ;;
  esac
fi

echo "UNKNOWN"; exit 2
