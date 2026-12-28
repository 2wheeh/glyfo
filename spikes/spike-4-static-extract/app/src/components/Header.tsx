export interface HeaderProps {
  navTitle: string;
}

export function Header({ navTitle }: HeaderProps) {
  return (
    <header>
      <h1>정적 서브셋 데모</h1>
      <p>폰트 추출 비교 도구 — {navTitle}</p>
      <p>0123456789</p>
      <p>{'!@#$%^&*()_+-=[]{}|;:,.<>?/'}</p>
    </header>
  );
}
