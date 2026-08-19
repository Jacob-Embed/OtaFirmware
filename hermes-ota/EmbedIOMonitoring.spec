# -*- mode: python ; coding: utf-8 -*-
from PyInstaller.utils.hooks import collect_all

datas = [('dist', 'dist'), ('ota/vendor/ControlCANFD.dll', 'ota/vendor')]
binaries = []
hiddenimports = ['can.interfaces.canalystii', 'psycopg_binary', 'bcrypt', 'jwt', 'ota.main', 'ota.db', 'ota.init_db', 'ota.auth', 'ota.broker', 'ota.image', 'ota.tcp_push', 'ota.serial_link', 'ota.usb_can', 'ota.embedded_pg', 'ota.proto.hermes_pb2']
tmp_ret = collect_all('amqtt')
datas += tmp_ret[0]; binaries += tmp_ret[1]; hiddenimports += tmp_ret[2]
tmp_ret = collect_all('uvicorn')
datas += tmp_ret[0]; binaries += tmp_ret[1]; hiddenimports += tmp_ret[2]
tmp_ret = collect_all('psycopg')
datas += tmp_ret[0]; binaries += tmp_ret[1]; hiddenimports += tmp_ret[2]
tmp_ret = collect_all('libusb')
datas += tmp_ret[0]; binaries += tmp_ret[1]; hiddenimports += tmp_ret[2]
tmp_ret = collect_all('usb')
datas += tmp_ret[0]; binaries += tmp_ret[1]; hiddenimports += tmp_ret[2]
tmp_ret = collect_all('canalystii')
datas += tmp_ret[0]; binaries += tmp_ret[1]; hiddenimports += tmp_ret[2]
tmp_ret = collect_all('can')
datas += tmp_ret[0]; binaries += tmp_ret[1]; hiddenimports += tmp_ret[2]


# This build shares a single global Python env (E:\python) with several
# unrelated CV/ML projects (easyocr, ultralytics, label-studio, streamlit,
# paddleocr, ...). None of those, or their heavy dependencies below, are
# imported anywhere in hermes-ota — collect_all() on can/usb/etc was
# sweeping them in as pure bloat (verified via pyi-archive_viewer: these
# accounted for over half the packaged exe's 21k+ files).
_UNRELATED_ML_CV_EXCLUDES = [
    'torch', 'torchvision', 'django', 'pandas', 'scipy', 'pyarrow', 'shapely',
    'numpy', 'matplotlib', 'sklearn', 'cv2', 'PIL', 'streamlit', 'easyocr',
    'ultralytics', 'paddle', 'paddleocr', 'label_studio', 'label_studio_sdk',
    'motmetrics', 'imgaug', 'skimage', 'supervision', 'visualdl', 'lap',
    'contourpy', 'opt_einsum', 'tifffile', 'pydeck', 'pdf2docx',
]

a = Analysis(
    ['run_app.py'],
    pathex=[],
    binaries=binaries,
    datas=datas,
    hiddenimports=hiddenimports,
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=_UNRELATED_ML_CV_EXCLUDES,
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
    upx=True,
    upx_exclude=[],
    runtime_tmpdir=None,
    console=False,
    disable_windowed_traceback=False,
    argv_emulation=False,
    target_arch=None,
    codesign_identity=None,
    entitlements_file=None,
    icon='installer/windows/app.ico',
)
