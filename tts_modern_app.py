import asyncio
import os
import queue
import re
import shutil
import sys
import threading
from pathlib import Path
from tkinter import filedialog, messagebox


APP_DIR = Path(__file__).resolve().parent
for extra in ("modern_vendor", "vendor"):
    path = APP_DIR / extra
    if path.exists():
        sys.path.insert(0, str(path))

import customtkinter as ctk

from tts_gui_app import (
    MODE_OPTIONS,
    PAUSE_OPTIONS,
    TEMPLATE_OPTIONS,
    VOICE_OPTIONS,
    synthesize_text,
)


ctk.set_appearance_mode("light")
ctk.set_default_color_theme("blue")


PRESETS = {
    "四六级完整": {
        "template": "完整模板：单词+释义+例句+翻译",
        "pause": "短停顿",
        "spell": False,
        "mode": "平衡模式（推荐）：标准英文，速度较快",
    },
    "背诵模式": {
        "template": "背诵模板：单词+例句+翻译",
        "pause": "中停顿",
        "spell": True,
        "mode": "平衡模式（推荐）：标准英文，速度较快",
    },
    "英文自测": {
        "template": "英文自测：单词+英文释义+例句",
        "pause": "短停顿",
        "spell": False,
        "mode": "平衡模式（推荐）：标准英文，速度较快",
    },
    "只读单词": {
        "template": "单词模板：只读单词/拼读",
        "pause": "中停顿",
        "spell": True,
        "mode": "平衡模式（推荐）：标准英文，速度较快",
    },
}


class ModernTTSApp(ctk.CTk):
    def __init__(self):
        super().__init__()
        self.title("文字转语音 MP3")
        self.geometry("1120x740")
        self.minsize(980, 660)

        self.status_queue = queue.Queue()
        self.output_dir_var = ctk.StringVar(value=str(Path.cwd()))
        self.output_name_var = ctk.StringVar(value="tts_output.mp3")
        self.voice_label_var = ctk.StringVar(value=list(VOICE_OPTIONS.keys())[0])
        self.mode_label_var = ctk.StringVar(value=list(MODE_OPTIONS.keys())[0])
        self.template_label_var = ctk.StringVar(value=list(TEMPLATE_OPTIONS.keys())[0])
        self.pause_label_var = ctk.StringVar(value="短停顿")
        self.rate_var = ctk.StringVar(value="-6%")
        self.spell_words_var = ctk.BooleanVar(value=False)
        self.use_cache_var = ctk.BooleanVar(value=True)
        self.status_var = ctk.StringVar(value="准备就绪。")

        self.build_ui()
        self.after(150, self.drain_status)

    def build_ui(self):
        self.grid_columnconfigure(1, weight=1)
        self.grid_rowconfigure(0, weight=1)

        sidebar = ctk.CTkFrame(self, width=210, corner_radius=0, fg_color="#111827")
        sidebar.grid(row=0, column=0, sticky="nsew")
        sidebar.grid_propagate(False)

        ctk.CTkLabel(
            sidebar,
            text="TTS Studio",
            font=ctk.CTkFont(size=24, weight="bold"),
            text_color="white",
        ).pack(anchor="w", padx=20, pady=(24, 4))
        ctk.CTkLabel(
            sidebar,
            text="四六级词表音频工具",
            text_color="#A7B0C0",
        ).pack(anchor="w", padx=20, pady=(0, 24))

        for name in PRESETS:
            ctk.CTkButton(
                sidebar,
                text=name,
                height=38,
                fg_color="#1F2937",
                hover_color="#374151",
                command=lambda n=name: self.apply_preset(n),
            ).pack(fill="x", padx=16, pady=5)

        ctk.CTkLabel(
            sidebar,
            text="提示：先选预设，再试听，最后生成。",
            wraplength=160,
            justify="left",
            text_color="#A7B0C0",
        ).pack(anchor="s", padx=20, pady=(36, 0))

        main = ctk.CTkFrame(self, fg_color="#F3F4F6", corner_radius=0)
        main.grid(row=0, column=1, sticky="nsew")
        main.grid_columnconfigure(0, weight=1)
        main.grid_rowconfigure(1, weight=1)

        header = ctk.CTkFrame(main, fg_color="transparent")
        header.grid(row=0, column=0, sticky="ew", padx=24, pady=(22, 12))
        header.grid_columnconfigure(0, weight=1)
        ctk.CTkLabel(
            header,
            text="文字转语音 MP3",
            font=ctk.CTkFont(size=26, weight="bold"),
            text_color="#111827",
        ).grid(row=0, column=0, sticky="w")
        ctk.CTkLabel(
            header,
            text="支持 word /音标/ 释义、例句、翻译；英文与中文自动分音色。",
            text_color="#4B5563",
        ).grid(row=1, column=0, sticky="w", pady=(4, 0))

        input_card = ctk.CTkFrame(main, corner_radius=12, fg_color="white")
        input_card.grid(row=1, column=0, sticky="nsew", padx=24, pady=(0, 12))
        input_card.grid_columnconfigure(0, weight=1)
        input_card.grid_rowconfigure(1, weight=1)
        ctk.CTkLabel(input_card, text="文本输入", font=ctk.CTkFont(size=16, weight="bold")).grid(
            row=0, column=0, sticky="w", padx=16, pady=(14, 6)
        )
        self.text = ctk.CTkTextbox(input_card, wrap="word", font=ctk.CTkFont(size=14))
        self.text.grid(row=1, column=0, sticky="nsew", padx=16, pady=(0, 16))
        self.text.insert(
            "1.0",
            "cricket /ˈkrɪkɪt/n. 蟋蟀；板球\n"
            "例句：The chirp of a cricket broke the silence of the night.\n"
            "翻译：蟋蟀的鸣叫声打破了夜晚的寂静。\n",
        )

        controls = ctk.CTkFrame(main, fg_color="transparent")
        controls.grid(row=2, column=0, sticky="ew", padx=24, pady=(0, 12))
        controls.grid_columnconfigure((0, 1), weight=1)

        rules = ctk.CTkFrame(controls, corner_radius=12, fg_color="white")
        rules.grid(row=0, column=0, sticky="nsew", padx=(0, 8))
        for i in range(2):
            rules.grid_columnconfigure(i, weight=1)
        ctk.CTkLabel(rules, text="朗读规则", font=ctk.CTkFont(size=16, weight="bold")).grid(
            row=0, column=0, columnspan=2, sticky="w", padx=16, pady=(14, 8)
        )
        self.add_select(rules, "模板", self.template_label_var, list(TEMPLATE_OPTIONS.keys()), 1, 0)
        self.add_select(rules, "停顿", self.pause_label_var, list(PAUSE_OPTIONS.keys()), 1, 1)
        self.add_select(rules, "模式", self.mode_label_var, list(MODE_OPTIONS.keys()), 2, 0)
        self.add_select(rules, "音色", self.voice_label_var, list(VOICE_OPTIONS.keys()), 2, 1)
        self.add_select(rules, "语速", self.rate_var, ["-20%", "-12%", "-8%", "-6%", "0%", "+8%", "+15%"], 3, 0)
        ctk.CTkCheckBox(rules, text="拼读单词", variable=self.spell_words_var).grid(
            row=3, column=1, sticky="w", padx=16, pady=(6, 14)
        )

        output = ctk.CTkFrame(controls, corner_radius=12, fg_color="white")
        output.grid(row=0, column=1, sticky="nsew", padx=(8, 0))
        output.grid_columnconfigure(1, weight=1)
        ctk.CTkLabel(output, text="输出设置", font=ctk.CTkFont(size=16, weight="bold")).grid(
            row=0, column=0, columnspan=3, sticky="w", padx=16, pady=(14, 8)
        )
        ctk.CTkLabel(output, text="保存目录").grid(row=1, column=0, sticky="w", padx=(16, 8), pady=8)
        ctk.CTkEntry(output, textvariable=self.output_dir_var).grid(row=1, column=1, sticky="ew", pady=8)
        ctk.CTkButton(output, text="选择", width=70, command=self.choose_output_dir).grid(
            row=1, column=2, padx=16, pady=8
        )
        ctk.CTkLabel(output, text="文件名").grid(row=2, column=0, sticky="w", padx=(16, 8), pady=8)
        ctk.CTkEntry(output, textvariable=self.output_name_var).grid(row=2, column=1, columnspan=2, sticky="ew", padx=(0, 16), pady=8)
        ctk.CTkCheckBox(output, text="使用缓存加速", variable=self.use_cache_var).grid(
            row=3, column=0, columnspan=2, sticky="w", padx=16, pady=(8, 14)
        )
        ctk.CTkButton(output, text="清理缓存", fg_color="#6B7280", hover_color="#4B5563", command=self.clear_cache).grid(
            row=3, column=2, padx=16, pady=(8, 14)
        )

        actions = ctk.CTkFrame(main, corner_radius=12, fg_color="white")
        actions.grid(row=3, column=0, sticky="ew", padx=24, pady=(0, 22))
        actions.grid_columnconfigure(2, weight=1)
        self.preview_button = ctk.CTkButton(actions, text="试听", width=110, command=self.start_preview)
        self.preview_button.grid(row=0, column=0, padx=(16, 8), pady=16)
        self.generate_button = ctk.CTkButton(actions, text="生成 MP3", width=130, command=self.start_generate)
        self.generate_button.grid(row=0, column=1, padx=8, pady=16)
        self.progress = ctk.CTkProgressBar(actions)
        self.progress.grid(row=0, column=2, sticky="ew", padx=16, pady=16)
        self.progress.set(0)
        ctk.CTkLabel(actions, textvariable=self.status_var, text_color="#4B5563").grid(
            row=1, column=0, columnspan=3, sticky="w", padx=16, pady=(0, 14)
        )

    def add_select(self, parent, label, variable, values, row, column):
        frame = ctk.CTkFrame(parent, fg_color="transparent")
        frame.grid(row=row, column=column, sticky="ew", padx=16, pady=6)
        ctk.CTkLabel(frame, text=label).pack(anchor="w")
        ctk.CTkOptionMenu(frame, variable=variable, values=values).pack(fill="x", pady=(4, 0))

    def apply_preset(self, name: str):
        preset = PRESETS[name]
        self.template_label_var.set(preset["template"])
        self.pause_label_var.set(preset["pause"])
        self.spell_words_var.set(preset["spell"])
        self.mode_label_var.set(preset["mode"])
        self.status_var.set(f"已应用预设：{name}")

    def choose_output_dir(self):
        path = filedialog.askdirectory(title="选择保存目录", initialdir=self.output_dir_var.get())
        if path:
            self.output_dir_var.set(path)

    def get_output_path(self) -> Path:
        name = self.output_name_var.get().strip() or "tts_output.mp3"
        if not name.lower().endswith(".mp3"):
            name += ".mp3"
            self.output_name_var.set(name)
        return Path(self.output_dir_var.get()).expanduser() / name

    def clear_cache(self):
        cache_dir = Path(self.output_dir_var.get()).expanduser() / ".tts_cache"
        if not cache_dir.exists():
            self.status_var.set("当前保存目录没有缓存。")
            return
        try:
            shutil.rmtree(cache_dir)
            self.status_var.set("缓存已清理。")
        except OSError as exc:
            messagebox.showerror("清理失败", str(exc))

    def start_generate(self):
        text = self.text.get("1.0", "end").strip()
        if not text:
            messagebox.showwarning("缺少文字", "请输入要转换的文字。")
            return
        output = self.get_output_path()
        output.parent.mkdir(parents=True, exist_ok=True)
        self.start_job(text, output, preview=False)

    def start_preview(self):
        text = self.get_preview_text()
        if not text:
            messagebox.showwarning("缺少文字", "请输入或选中要试听的文字。")
            return
        output = self.get_output_path()
        preview_path = output.parent / "_tts_preview.mp3"
        preview_path.parent.mkdir(parents=True, exist_ok=True)
        self.start_job(text, preview_path, preview=True)

    def get_preview_text(self):
        try:
            selected = self.text.get("sel.first", "sel.last").strip()
            if selected:
                return selected
        except Exception:
            pass
        lines = [line for line in self.text.get("1.0", "end").splitlines() if line.strip()]
        return "\n".join(lines[:8]).strip()

    def start_job(self, text: str, output: Path, preview: bool):
        self.generate_button.configure(state="disabled")
        self.preview_button.configure(state="disabled")
        self.progress.set(0)
        self.status_var.set("准备生成 ...")
        thread = threading.Thread(
            target=self.worker,
            args=(
                text,
                output,
                VOICE_OPTIONS[self.voice_label_var.get()],
                self.rate_var.get().strip() or "-6%",
                MODE_OPTIONS[self.mode_label_var.get()],
                self.spell_words_var.get(),
                TEMPLATE_OPTIONS[self.template_label_var.get()],
                PAUSE_OPTIONS[self.pause_label_var.get()],
                self.use_cache_var.get(),
                preview,
            ),
            daemon=True,
        )
        thread.start()

    def worker(self, text, output, voice_choice, rate, mode, spell_words, template, pause_text, use_cache, preview):
        try:
            asyncio.run(
                synthesize_text(
                    text,
                    output,
                    voice_choice,
                    rate,
                    mode,
                    spell_words,
                    template,
                    pause_text,
                    use_cache,
                    progress=lambda msg: self.status_queue.put(("status", msg)),
                )
            )
            self.status_queue.put(("preview" if preview else "done", str(output)))
        except Exception as exc:
            self.status_queue.put(("error", str(exc)))

    def drain_status(self):
        try:
            while True:
                kind, message = self.status_queue.get_nowait()
                if kind == "status":
                    self.status_var.set(message)
                    match = re.search(r"正在生成\s+(\d+)/(\d+)", message)
                    if match:
                        current, total = int(match.group(1)), int(match.group(2))
                        if total:
                            self.progress.set(current / total)
                elif kind == "done":
                    self.finish_job()
                    self.status_var.set("生成完成。")
                    messagebox.showinfo("生成完成", f"音频已保存：\n{message}")
                elif kind == "preview":
                    self.finish_job()
                    self.status_var.set("试听已生成。")
                    try:
                        os.startfile(message)
                    except OSError:
                        messagebox.showinfo("试听已生成", f"试听文件已保存：\n{message}")
                elif kind == "error":
                    self.generate_button.configure(state="normal")
                    self.preview_button.configure(state="normal")
                    self.progress.set(0)
                    self.status_var.set("生成失败。")
                    messagebox.showerror("生成失败", message)
        except queue.Empty:
            pass
        self.after(150, self.drain_status)

    def finish_job(self):
        self.generate_button.configure(state="normal")
        self.preview_button.configure(state="normal")
        self.progress.set(1)


def main():
    app = ModernTTSApp()
    app.mainloop()


if __name__ == "__main__":
    main()
