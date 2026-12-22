#!/usr/bin/env python3
# Jarvis in the Linux system tray (PREVIEW: written, not yet run on a real machine). GTK 3 and AppIndicator.
#
# Starts `jarvis agent` and talks to it one JSON line at a time (src/tray-agent.ts). The icon and its label show the
# state (idle, watching, listening, working, waiting for you). "Ask Jarvis" to type a task; push to talk is not built
# on Linux yet. Confirm prompts open in a dialog of Jarvis's own.
import json, subprocess, sys, threading, webbrowser
import gi
gi.require_version("Gtk", "3.0")
from gi.repository import Gtk, GLib
try:
    gi.require_version("AyatanaAppIndicator3", "0.1")
    from gi.repository import AyatanaAppIndicator3 as AppIndicator
except Exception:
    gi.require_version("AppIndicator3", "0.1")
    from gi.repository import AppIndicator3 as AppIndicator

CLI = sys.argv[1] if len(sys.argv) > 1 else "jarvis"
BUSINESS = "https://ferratalabs.ai/contact/?utm_source=jarvis&utm_medium=product&utm_campaign=parallax"
agent = subprocess.Popen([CLI, "agent"], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, bufsize=1)
status = {"lines": ["Starting"], "mode": "dry", "watching": False, "working": False, "state": "idle"}
ind = AppIndicator.Indicator.new("jarvis", "jarvis", AppIndicator.IndicatorCategory.APPLICATION_STATUS)
ind.set_status(AppIndicator.IndicatorStatus.ACTIVE)

def send(obj):
    try:
        agent.stdin.write(json.dumps(obj) + "\n"); agent.stdin.flush()
    except Exception:
        pass

def ask_text(title, prompt):
    d = Gtk.Dialog(title=title, flags=0)
    d.add_buttons("Cancel", Gtk.ResponseType.CANCEL, "Go", Gtk.ResponseType.OK)
    box = d.get_content_area(); box.add(Gtk.Label(label=prompt))
    e = Gtk.Entry(); e.set_activates_default(True); box.add(e); d.set_default_response(Gtk.ResponseType.OK)
    d.show_all(); r = d.run(); t = e.get_text().strip(); d.destroy()
    return t if r == Gtk.ResponseType.OK and t else None

def build():
    m = Gtk.Menu()
    for l in status.get("lines", []):
        i = Gtk.MenuItem(label=l); i.set_sensitive(False); m.append(i)
    m.append(Gtk.SeparatorMenuItem())
    def add(label, fn, sensitive=True):
        i = Gtk.MenuItem(label=label); i.connect("activate", lambda *_: fn()); i.set_sensitive(sensitive); m.append(i)
    add("Ask Jarvis…", lambda: (lambda t: t and send({"c": "ask", "text": t}))(ask_text("Ask Jarvis", "What should Jarvis do?")))
    for mid, label in (("dry", "Dry run: plan, act on nothing"), ("drive", "Drive: act, asking before anything consequential"), ("guide", "Guide: point and explain, never act")):
        i = Gtk.CheckMenuItem(label=label); i.set_active(status.get("mode") == mid)
        i.connect("activate", lambda _w, x=mid: send({"c": "mode", "mode": x})); m.append(i)
    w = Gtk.CheckMenuItem(label="Watch my activity"); w.set_active(bool(status.get("watching")))
    w.connect("activate", lambda *_: send({"c": "watch", "on": not status.get("watching")})); m.append(w)
    add("Stop", lambda: send({"c": "stop"}), bool(status.get("working")))
    add("Open dashboard", lambda: send({"c": "dashboard"}))
    add("Settings…", lambda: send({"c": "setup"}))
    m.append(Gtk.SeparatorMenuItem())
    add("Bring Jarvis to your business", lambda: webbrowser.open(BUSINESS))
    m.append(Gtk.SeparatorMenuItem())
    add("Quit Jarvis", lambda: send({"c": "quit"}))
    m.show_all(); ind.set_menu(m)
    ind.set_label("" if status.get("state") in ("idle", "watching") else status.get("state", ""), "")

def handle(msg):
    t = msg.get("t")
    if t == "status":
        status.update(msg); build()
    elif t == "confirm":
        d = Gtk.MessageDialog(flags=0, message_type=Gtk.MessageType.QUESTION, buttons=Gtk.ButtonsType.NONE, text=msg.get("title", "Allow this action?"))
        d.format_secondary_text("Jarvis wants to do this for you. Nothing happens unless you allow it.")
        d.add_buttons("Not now", Gtk.ResponseType.NO, "Allow once", Gtk.ResponseType.YES); d.set_default_response(Gtk.ResponseType.NO)
        r = d.run(); d.destroy(); send({"c": "confirm", "id": msg.get("id"), "ok": r == Gtk.ResponseType.YES})
    elif t == "question":
        send({"c": "answer", "id": msg.get("id"), "text": ask_text("Jarvis asks", msg.get("text", ""))})
    elif t == "open":
        webbrowser.open(msg.get("url", ""))
    elif t == "bye":
        Gtk.main_quit()
    return False

def reader():
    for line in agent.stdout:
        try:
            GLib.idle_add(handle, json.loads(line))
        except Exception:
            pass
    GLib.idle_add(Gtk.main_quit)

threading.Thread(target=reader, daemon=True).start()
build(); send({"c": "hello"})
Gtk.main()
