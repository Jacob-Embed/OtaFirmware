# -*- mode: python ; coding: utf-8 -*-
# Linux (aarch64 / Raspberry Pi, Debian 12) build. Adapted from the Windows
# EmbedIOMonitoring.spec: drops the Windows-only ControlCANFD.dll (Waveshare
# USB-CAN-FD support — no Linux driver exists for it, so there's nothing to
# bundle) and disables UPX (not installed on this box). CAN hardware support
# on this build is limited to whatever python-can backends work over Linux
# SocketCAN/serial; the Windows-specific USB-CAN-FD and Kvaser Windows-driver
# paths in ota/usb_can.py simply detect nothing here, which is expected.
from PyInstaller.utils.hooks import collect_all

datas = [('dist', 'dist')]
binaries = []
hiddenimports = ['can.interfaces.canalystii', 'psycopg_binary', 'bcrypt', 'jwt', 'ota.main', 'ota.db', 'ota.init_db', 'ota.auth', 'ota.broker', 'ota.image', 'ota.tcp_push', 'ota.serial_link', 'ota.usb_can', 'ota.embedded_pg', 'ota.proto.hermes_pb2']
tmp_ret = collect_all('amqtt')
datas += tmp_ret[0]; binaries += tmp_ret[1]; hiddenimports += tmp_ret[2]
tmp_ret = collect_all('uvicorn')
datas += tmp_ret[0]; binaries += tmp_ret[1]; hiddenimports += tmp_ret[2]
tmp_ret = collect_all('psycopg')
datas += tmp_ret[0]; binaries += tmp_ret[1]; hiddenimports += tmp_ret[2]
tmp_ret = collect_all('usb')
datas += tmp_ret[0]; binaries += tmp_ret[1]; hiddenimports += tmp_ret[2]
tmp_ret = collect_all('canalystii')
datas += tmp_ret[0]; binaries += tmp_ret[1]; hiddenimports += tmp_ret[2]
tmp_ret = collect_all('can')
datas += tmp_ret[0]; binaries += tmp_ret[1]; hiddenimports += tmp_ret[2]

a = Analysis(
    ['run_app.py'],
    pathex=[],
    binaries=binaries,
    datas=datas,
    hiddenimports=hiddenimports,
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=[],
    noarchive=False,
    optimize=0,
)
pyz = PYZ(a.pure)

exe = EXE(
    pyz,
    a.scripts,
    a.binaries,
    a.datas,
    [],
    name='EmbedIOMonitoring',
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    upx_exclude=[],
    runtime_tmpdir=None,
    console=True,
    disable_windowed_traceback=False,
    argv_emulation=False,
    target_arch=None,
    codesign_identity=None,
    entitlements_file=None,
)
