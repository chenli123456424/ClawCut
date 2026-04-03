"""
jianying_bridge.py
用于读取和修改剪映草稿文件 draft_content.json
"""

import json
import sys
from pathlib import Path


def load_draft(draft_path: str) -> dict:
    """加载剪映草稿文件"""
    path = Path(draft_path)
    if not path.exists():
        raise FileNotFoundError(f"草稿文件不存在: {draft_path}")
    with open(path, "r", encoding="utf-8") as f:
        return json.load(f)


def save_draft(draft: dict, draft_path: str) -> None:
    """保存修改后的草稿文件"""
    with open(draft_path, "w", encoding="utf-8") as f:
        json.dump(draft, f, ensure_ascii=False, indent=2)
    print(f"草稿已保存: {draft_path}")


def apply_edit(draft: dict, instructions: dict) -> dict:
    """
    根据指令修改草稿内容
    instructions 示例:
    {
        "action": "trim",
        "segment_id": "xxx",
        "start": 1000000,  # 单位: 微秒
        "end": 5000000
    }
    """
    # TODO: 根据 OpenClaw 技能输出实现具体编辑逻辑
    print(f"应用编辑指令: {instructions}")
    return draft


if __name__ == "__main__":
    if len(sys.argv) < 2:
        print("用法: python jianying_bridge.py <draft_content.json路径>")
        sys.exit(1)

    draft_path = sys.argv[1]
    draft = load_draft(draft_path)
    print(f"草稿加载成功，包含 {len(draft.get('tracks', []))} 条轨道")
