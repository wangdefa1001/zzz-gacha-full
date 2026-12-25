import json
from pathlib import Path

def main():
    lines = Path('build-report.txt').read_text(encoding='utf-8').splitlines()
    report = json.loads(lines[-1])
    assert isinstance(report, dict) and isinstance(report.get('changed'), bool)
    print('changed=' + ('true' if report['changed'] else 'false'))
    print('version=' + str(report.get('version', '')))

if __name__ == '__main__':
    main()
