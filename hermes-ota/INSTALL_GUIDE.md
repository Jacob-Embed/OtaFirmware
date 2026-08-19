# Embed I/O Monitoring — Installation Guide

A complete, step-by-step guide to installing Embed I/O Monitoring on a Windows PC.
Written in plain language on purpose — no computer background needed to follow it.
Every step also explains *why* it's there, so if something looks slightly different
on your screen, you'll still understand what's supposed to be happening.

---

## Before you start

**Things you need ready, and why each one matters:**

- **Administrator access on the PC.** During installation, Windows will ask "do you
  want to allow this app to make changes to your device?" — you (or whoever has the
  admin password) needs to be able to click Yes. This is needed because part of the
  install process sets up drivers (small pieces of software that let Windows talk to
  a physical CAN adapter device) — and Windows only allows an administrator to install
  those, the same way it would for any hardware driver, like a printer or a webcam.

- **An internet connection, at least during install.** The installer downloads three
  driver files automatically while it runs (explained in detail further down). Without
  internet, those three downloads will fail — the app itself still installs fine, but
  you'd need to install those drivers by hand afterward instead.

- **About 10 to 15 minutes of time.** Most of this is the installer working in the
  background; you'll only need to click a few buttons yourself.

- **At least 500 MB of free disk space.** The app itself is small, but it also
  includes its own private copy of a database program (so you don't need to install
  one separately) and three device drivers, which together take up some space.

**Which installer file to run — read this carefully, it matters:**

You may have been given one or two files. They look similar but do very different
things, and using the wrong one causes a real error later (one we'll also cover in
Troubleshooting).

| Filename | What it is | When to use it |
|---|---|---|
| **`EmbedIOMonitoringSetup-x.y.z.exe`** (the *x.y.z* will be a version number, like 2.1.0) | The **full** installer. Contains the app, its own private database, and all three device drivers. | Use this one if the PC has **never had Embed I/O Monitoring installed on it before**. This is the one almost everyone should use. |
| `EmbedIOMonitoringUpdate-x.y.z.exe` | A **small update-only** installer. Contains only the app itself — no database, no drivers. | Only use this if the PC **already has** Embed I/O Monitoring working on it, and you're just installing a newer version. |

**A simple way to tell them apart if you're ever unsure:** look at the file size. The
full installer (`Setup`) is a large file, over 100 MB. The small update-only one
(`Update`) is noticeably smaller, around 80 MB. If in doubt, pick the larger file — the
full installer always works safely even on a PC that's brand new to this software.

---

## Step-by-step installation

**Step 1 — Double-click the installer file.**
Find `EmbedIOMonitoringSetup-x.y.z.exe` (see the table above) wherever it was saved —
usually your Downloads folder or a USB drive — and double-click it to start.

**Step 2 — A blue "Windows protected your PC" screen may appear.**
This is Windows being cautious about any installer it hasn't seen many times before —
it does **not** mean something is wrong or unsafe. Click the small **More info** text,
then click the **Run anyway** button that appears. If this screen doesn't show up at
all, that's fine too — just continue to the next step.

**Step 3 — A "Do you want to allow this app to make changes to your device?" box
appears.**
This is Windows asking for the administrator permission mentioned earlier. Click
**Yes**. If you're not the administrator yourself, you may need to type an
administrator's password here, or have that person click Yes for you.

**Step 4 — The installer wizard window opens.**
You'll see a welcome screen, then a license agreement screen. Click **Next** on each
of these — there's nothing to fill in yet.

**Step 5 — Choose where to install it.**
A screen shows a suggested folder, `C:\Program Files\EmbedIOMonitoring`. For almost
everyone, this default location is the right choice — just click **Next** without
changing anything, unless someone has specifically told you to pick a different
location.

**Step 6 — Click the Install button.**
This is the point where the installer actually starts doing work. A progress bar
appears, along with a series of status messages — the next section explains exactly
what each one means, so you know what to expect and that everything is going
normally.

**Step 7 — Wait for it to finish.**
This can take a few minutes — most of the time is spent copying the database program
and downloading the drivers, not because anything is stuck.

**Step 8 — The "Completing Setup" screen appears.**
There's a checkbox offering to launch the app right away, and a **Finish** button.
Before clicking Finish, read the next two sections first ("What actually happens
during install" if you saw any warning messages, and "Restart — is it actually
needed?") so you know what, if anything, to do next.

---

## What actually happens during install (so the messages make sense)

While the progress bar is running, a series of small status messages appear one after
another near the bottom of the window. All three of the following are completely
automatic — there is nothing to click or type in response to any of them:

- **"Installing Kvaser CAN driver..."** — Kvaser is a brand of CAN adapter (the small
  device that plugs into a USB port and lets this computer "listen" to the equipment's
  CAN bus wiring). This step quietly downloads and installs the driver software that
  Windows needs in order to recognize that specific brand of adapter.

- **"Installing Waveshare USB-CAN-FD driver..."** — same idea, but for a different
  brand/model of adapter, called Waveshare USB-CAN-FD.

- **"Installing Waveshare USB-CAN-B driver..."** — a second Waveshare adapter model,
  slightly different from the one above.

**Why all three, even though you probably only own one adapter?** Because it's simpler
and safer to install all three drivers every time than to ask you to know in advance
exactly which one you'll need. Having an extra, unused driver installed causes no
problems at all — but *missing* the one you actually need would stop your adapter from
working. So all three go in automatically, and whichever adapter you actually plug in
later will just work.

**If a popup appears saying one or more drivers "could not be installed
automatically":**
This means, at that exact moment, the installer could not reach the internet to
download that particular driver — most commonly because there was no internet
connection at all during the install, or something (like a company firewall) blocked
it. Read the popup, then click **OK** — this does **not** stop the rest of the
installation, and the app itself will still install and work normally. The only thing
affected is that specific driver, which you would then need to install by hand later,
or fix by connecting to the internet and running this same installer again.

---

## Restart — is it actually needed?

Sometimes, right after installing, Windows tells you a restart is needed. This section
explains why, in plain terms, and helps you decide whether you actually need to do it
right now or can wait.

**Why does this happen at all?**
Installing a device driver (specifically, the Kvaser one) is different from installing
a normal program. A driver is a piece of software that becomes part of Windows itself,
running at a deeper level so it can talk directly to a physical device. Sometimes,
Windows can only fully "switch on" a newly installed driver after the next restart —
this is a completely normal, standard part of how Windows handles driver installations
in general, for any brand of hardware, not something specific to a problem with this
particular installer.

**So — do you actually need to restart immediately?**

- **If all you want to do right now is open the app, sign in, and look around the
  screens:** No, you can safely skip restarting for now. The app itself, the
  dashboard, signing in — none of that depends on the driver restart.

- **If you're about to plug in and use a Kvaser-brand CAN adapter:** Yes, restart the
  computer first. Otherwise, Windows may not properly recognize the adapter yet, and
  it won't show up where you'd expect it to on the Connect page.

- **If you're using a Waveshare-brand adapter instead (either model):** No restart
  needed, for either one — those two specific drivers install cleanly without this
  requirement.

**If you're not sure which adapter you have, or just want the simplest possible
answer:** restarting the computer once, right after installing, is always a safe
choice — it never causes a problem, it just isn't always strictly required.

---

## First launch

**Step 1.** The app should open automatically in your web browser right after
installing (if you left the "launch" checkbox ticked on the final screen). If it
doesn't open automatically, or you're opening it again later, look for a shortcut
named **Embed I/O Monitoring** on your Desktop or in the Windows Start Menu, and
double-click it.

**Step 2 — Creating your account (first time only).**
Click **Sign Up**. Fill in:
- Your name (this is just how you'll be identified inside the app)
- Your email address
- A password of your choosing, typed twice to confirm it

Then click **Send verification code**.

**Step 3 — Checking your email.**
A 6-digit code will be sent by email, to confirm the account is really being created
by a real person. This sending is already fully set up in advance — you don't need to
configure any email settings yourself. Check the inbox for the address that's been
arranged to receive these codes, enter the 6-digit number into the app, and your
account is created.

**Step 4 — Everyday use.**
From this point on, every time you open the app, just use **Sign In** instead — Sign
Up is only ever needed once, the very first time.

---

## Troubleshooting during or after install

**"Embed I/O Monitoring — Database not reachable" appears right after installing:**
This almost always means the wrong installer file was used — specifically, the small
`Update` file was run on a PC that never had the app installed before, instead of the
full `Setup` file (see the table near the top of this guide for the difference). The
`Update` file doesn't include the database at all, since it assumes one is already
there from an earlier install. **To fix it:** uninstall (see the Uninstalling section
below), then run `EmbedIOMonitoringSetup-x.y.z.exe` — the larger, full file — instead.

**A driver warning popup appeared partway through installing:**
This is covered in detail in the "What actually happens during install" section above
— in short, it means no internet connection was available at that moment for one of
the three drivers, and it does not mean the whole installation failed.

**Antivirus software, or a company firewall, blocks the installer or the driver
downloads:**
Some antivirus programs are cautious about new or unfamiliar installers, and some
office networks block certain downloads by default. If this happens, ask your IT
department or administrator to make a one-time exception for this installer, or ask
whoever gave you this installer whether an offline version (one that doesn't need to
download anything during install) is available instead.

**The Sign Up screen says "Email OTP is not configured on this server":**
This message means the copy of the installer being used wasn't properly set up to send
emails. On a correctly prepared installer, this should never appear. If you see this,
it's best to contact support rather than trying to fix the email settings yourself.

**The installer seems stuck or frozen:**
Give it a few minutes before assuming something is wrong — copying the database files
and downloading drivers can genuinely take a little while, especially on a slower
internet connection. If it truly hasn't moved at all for 10 minutes or more, it's
reasonable to cancel and try again, ideally with a better internet connection.

---

## Uninstalling

**Step 1.** Open Windows Settings, go to **Apps**, find **Embed I/O Monitoring** in
the list, and choose **Uninstall**. (On older versions of Windows, this is found under
Control Panel → Programs and Features instead.)

**Step 2.** This removes the application program files themselves.

**Step 3 — important to know:** your data is **deliberately kept**, not deleted, by a
normal uninstall. This includes board configurations, user accounts, and the database
contents. This is intentional — it means if you're uninstalling only to reinstall a
newer version, or to fix a problem, nothing you've already set up is lost. If you
genuinely want every trace of the app removed, including all data, you would need to
manually delete the install folder afterward (normally
`C:\Program Files\EmbedIOMonitoring`) — but this is rarely what you actually want to
do, so only do this if you're sure.
