"""Run the same offline checks in VS Code, a shell, or CI."""
from pathlib import Path
import shutil
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]


def main():
    sys.path.insert(0, str(ROOT))
    from build_windows import build_environment

    node = shutil.which('node')
    if not node:
        sys.exit('完整检查需要 Node.js。单独运行 Python 测试请使用 python -B -m unittest discover -v')
    env = build_environment(ROOT / 'build')
    subprocess.run([sys.executable, '-B', '-m', 'unittest', 'discover', '-v'], cwd=ROOT, env=env, check=True)
    for script in sorted((ROOT / 'public').glob('*.js')):
        subprocess.run([node, '--check', script], cwd=ROOT, env=env, check=True)
    tests = sorted((ROOT / 'tests').glob('test_*.js'))
    if not tests:
        sys.exit('未找到 tests/test_*.js')
    subprocess.run([node, '--test', *tests], cwd=ROOT, env=env, check=True)


if __name__ == '__main__':
    main()
