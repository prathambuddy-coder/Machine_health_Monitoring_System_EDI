export default function Motor() {
  return (
    <svg
      className="motor"
      viewBox="0 0 290 145"
      role="img"
      aria-label="Technical illustration of a geared DC motor"
    >
      <defs>
        <pattern id="grid" width="14" height="14" patternUnits="userSpaceOnUse">
          <path d="M14 0H0V14" fill="none" stroke="#74958a" opacity=".2" />
        </pattern>
      </defs>
      <rect width="290" height="145" fill="url(#grid)" />
      <g
        transform="translate(6 -3) rotate(-13 145 80)"
        stroke="#486d60"
        strokeWidth="1.5"
        strokeLinejoin="round"
      >
        <path fill="#bed1c4" d="M110 108l-7 14 18 6 17-10 39 4 15-8-8-14z" />
        <path fill="#c8d9cd" d="M121 42l75 6c29 3 32 63 6 69l-80-7z" />
        <ellipse cx="197" cy="82" rx="22" ry="34" fill="#aec5b6" />
        <ellipse cx="199" cy="82" rx="15" ry="26" fill="#d4e1d7" />
        <path d="M201 56l17 1v8l-12-1m1 37 13 2v8l-17-3" fill="#b1c9b9" />
        {[0, 1, 2, 3, 4, 5, 6].map((i) => (
          <path
            key={i}
            d={`M${130 + i * 8} 45q26 31 5 67`}
            fill="none"
            opacity=".76"
          />
        ))}
        <path d="M83 36l41 5c35 7 39 66 10 76l-47-4z" fill="#adc6b5" />
        <ellipse cx="87" cy="75" rx="31" ry="40" fill="#d7e5d9" />
        <ellipse cx="86" cy="75" rx="24" ry="32" fill="none" />
        <ellipse cx="85" cy="75" rx="13" ry="19" fill="#a7bdad" />
        <path fill="#bed2c4" d="M41 63l43 3q9 9 0 18l-45-4z" />
        <ellipse cx="40" cy="72" rx="5" ry="9" fill="#dee9e1" />
        {[
          [77, 43],
          [104, 65],
          [94, 105],
          [65, 86],
        ].map(([x, y]) => (
          <circle key={x} cx={x} cy={y} r="3" fill="#789887" />
        ))}
      </g>
      <g fill="none" stroke="#7f9f90" strokeDasharray="3 3">
        <path d="M12 64l255 32M61 127l36-113" />
      </g>
    </svg>
  );
}
