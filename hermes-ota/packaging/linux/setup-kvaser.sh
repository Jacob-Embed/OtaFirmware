#!/bin/bash
# Kvaser CAN adapter driver setup for Linux (tested on Debian 12 / Raspberry Pi OS,
# aarch64). Only needed if you're using a Kvaser adapter (Leaf Light, etc.) —
# not needed for USB-CAN-FD (Waveshare) adapters, which aren't supported on
# Linux at all (Windows-only driver).
#
# IMPORTANT: unplug the Kvaser adapter before running this script, and only
# plug it back in after it finishes.
set -e

echo "== Installing build prerequisites =="
sudo apt-get update -qq
sudo apt-get install -y build-essential git dkms "linux-headers-$(uname -r)" >/dev/null

echo "== Cloning Kvaser's Linux driver/SDK (linuxcan) =="
rm -rf /tmp/kvaser-linuxcan
git clone --depth 1 https://github.com/astuff/kvaser-linuxcan.git /tmp/kvaser-linuxcan

echo "== Building the kernel modules =="
# NOTE: this driver's Makefile has a known incompatibility with modern (5.x/6.x)
# kernels' modpost step — it looks for a Module.symvers file that doesn't
# exist yet on a first build. Pre-creating an empty one works around it.
cd /tmp/kvaser-linuxcan/common
touch Module.symvers
make

cd /tmp/kvaser-linuxcan/leaf
touch Module.symvers
make

echo "== Installing the modules, udev rules, and control scripts =="
sudo ./installscript.sh
cd /tmp/kvaser-linuxcan/common
sudo ./installscript.sh

echo "== Loading modules for this session =="
sudo insmod /tmp/kvaser-linuxcan/common/kvcommon.ko 2>/dev/null || true
sudo insmod /tmp/kvaser-linuxcan/leaf/leaf.ko 2>/dev/null || true

echo
echo "Kvaser driver setup complete."
echo "Plug the Kvaser adapter in now — the udev rule will handle everything"
echo "else (module reload + /dev/leaf<N> node creation) automatically, on"
echo "this plug-in and every one after, including across reboots."
