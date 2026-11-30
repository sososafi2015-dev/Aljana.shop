import React from 'react';

interface ExecutiveBoardBackdropSvgProps {
  className?: string;
}

export const ExecutiveBoardBackdropSvg: React.FC<ExecutiveBoardBackdropSvgProps> = ({
  className = '',
}) => {
  return (
    <svg
      viewBox="0 0 280 230"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      focusable="false"
      className={className}
    >
      <defs>
        <radialGradient id="board-emerald-aura" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#10B981" stopOpacity="0.22" />
          <stop offset="65%" stopColor="#34D399" stopOpacity="0.08" />
          <stop offset="100%" stopColor="#10B981" stopOpacity="0" />
        </radialGradient>
        <radialGradient id="board-orange-aura" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#F97316" stopOpacity="0.20" />
          <stop offset="70%" stopColor="#FB923C" stopOpacity="0.06" />
          <stop offset="100%" stopColor="#F97316" stopOpacity="0" />
        </radialGradient>
        <linearGradient id="board-suit-center" x1="100" y1="88" x2="180" y2="176" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#047857" />
          <stop offset="100%" stopColor="#065F46" />
        </linearGradient>
        <linearGradient id="board-suit-side" x1="60" y1="96" x2="220" y2="176" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#059669" />
          <stop offset="100%" stopColor="#0F766E" />
        </linearGradient>
        <linearGradient id="board-desk-grad" x1="18" y1="176" x2="264" y2="196" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" />
          <stop offset="100%" stopColor="#ECFDF5" />
        </linearGradient>
        <linearGradient id="board-seal-grad" x1="62" y1="92" x2="96" y2="126" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FB923C" />
          <stop offset="100%" stopColor="#EA580C" />
        </linearGradient>
      </defs>

      {/* Soft Institutional Ambient Halos */}
      <circle cx="144" cy="116" r="96" fill="url(#board-emerald-aura)" />
      <circle cx="72" cy="94" r="54" fill="url(#board-orange-aura)" />

      {/* Subtle Architectural Governance Arc & Nodes */}
      <path
        d="M50 74C70 36 114 20 156 24C196 28 226 52 242 88"
        stroke="#059669"
        strokeOpacity="0.2"
        strokeWidth="1.5"
        strokeDasharray="4 4"
        strokeLinecap="round"
      />
      <circle cx="196" cy="36" r="3.5" fill="#F97316" fillOpacity="0.45" />
      <circle cx="242" cy="88" r="3" fill="#10B981" fillOpacity="0.45" />
      <circle cx="46" cy="142" r="2.5" fill="#059669" fillOpacity="0.35" />

      {/* Floating Association Statute & General Assembly Minutes Document */}
      <g opacity="0.96">
        <rect
          x="24"
          y="40"
          width="58"
          height="74"
          rx="8"
          fill="#FFFFFF"
          stroke="#A7F3D0"
          strokeWidth="1.6"
        />
        <rect x="32" y="49" width="42" height="7" rx="3.5" fill="#10B981" fillOpacity="0.88" />
        <rect x="32" y="63" width="38" height="4" rx="2" fill="#CBD5E1" />
        <rect x="32" y="73" width="28" height="4" rx="2" fill="#CBD5E1" />
        <rect x="64" y="73" width="10" height="4" rx="2" fill="#FB923C" fillOpacity="0.85" />
        <rect x="32" y="83" width="34" height="4" rx="2" fill="#CBD5E1" />
        <rect x="32" y="93" width="22" height="4" rx="2" fill="#E2E8F0" />
        <line x1="32" y1="102" x2="74" y2="102" stroke="#E2E8F0" strokeWidth="1.2" />
      </g>

      {/* Official Executive Approval Seal */}
      <g>
        <circle
          cx="76"
          cy="106"
          r="15"
          fill="#FFFFFF"
          stroke="url(#board-seal-grad)"
          strokeWidth="3"
        />
        <circle cx="76" cy="106" r="10.5" fill="#ECFDF5" />
        <path
          d="M71 106.5L74.5 110L81.5 102.5"
          stroke="#059669"
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </g>

      {/* Left Council Member (Executive Officer) */}
      <g opacity="0.92">
        <rect x="92" y="94" width="12" height="11" rx="5" fill="#E2AF8D" />
        <circle cx="98" cy="79" r="14" fill="#EEC09F" />
        <path
          d="M84 76C86 65 92 61 99 61C106 61 112 66 112 75C108 71 102 70 96 71C90 72 86 73 84 76Z"
          fill="#1E293B"
        />
        <path
          d="M71 175C72 132 81 105 98 105C115 105 124 132 125 175H71Z"
          fill="url(#board-suit-side)"
        />
        <path d="M90 105L98 125L106 105H90Z" fill="#FFFFFF" />
      </g>

      {/* Right Council Member (Executive Officer) */}
      <g opacity="0.92">
        <rect x="180" y="94" width="12" height="11" rx="5" fill="#E2AF8D" />
        <circle cx="186" cy="79" r="14" fill="#EEC09F" />
        <path
          d="M172 76C174 65 180 61 187 61C194 61 200 66 200 75C196 71 190 70 184 71C178 72 174 73 172 76Z"
          fill="#1E293B"
        />
        <path
          d="M159 175C160 132 169 105 186 105C203 105 212 132 213 175H159Z"
          fill="url(#board-suit-side)"
        />
        <path d="M178 105L186 125L194 105H178Z" fill="#FFFFFF" />
      </g>

      {/* Center Executive Chair Backrest */}
      <rect
        x="114"
        y="78"
        width="56"
        height="72"
        rx="16"
        fill="#E2E8F0"
        fillOpacity="0.72"
        stroke="#CBD5E1"
        strokeWidth="1.5"
      />

      {/* Center Figure: Association President / Executive Chair */}
      <g>
        <rect x="134" y="77" width="16" height="14" rx="6" fill="#E8B896" />
        <path
          d="M121 60C121 44 130 35 142 35C154 35 163 44 163 60C163 65 160 68 157 68H127C124 68 121 65 121 60Z"
          fill="#1E293B"
        />
        <circle cx="142" cy="59" r="17" fill="#F3C6A5" />
        <path
          d="M125 55C127 43 135 38 144 38C153 38 159 44 159 54C154 49 148 48 140 49C133 50 129 52 125 55Z"
          fill="#0F172A"
        />

        {/* President Blazer */}
        <path
          d="M99 175C100 125 114 92 142 92C170 92 184 125 185 175H99Z"
          fill="url(#board-suit-center)"
        />
        {/* Crisp White Shirt V-Collar */}
        <path d="M131 92L142 124L153 92H131Z" fill="#FFFFFF" />
        {/* Warm Orange Institutional Tie */}
        <path d="M140 97L144 97L145.5 115L142 122L138.5 115L140 97Z" fill="#F97316" />
        <path d="M131 92L125 113L142 126" stroke="#064E3B" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        <path d="M153 92L159 113L142 126" stroke="#064E3B" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
      </g>

      {/* Stacked Governance Binders on Desk Right */}
      <g>
        <rect x="214" y="160" width="46" height="16" rx="3.5" fill="#059669" />
        <rect x="220" y="165" width="18" height="6" rx="2" fill="#FFFFFF" fillOpacity="0.9" />
        <rect x="218" y="145" width="40" height="15" rx="3.5" fill="#F97316" />
        <rect x="224" y="150" width="16" height="5" rx="1.5" fill="#FFFFFF" fillOpacity="0.92" />
        <rect x="222" y="131" width="34" height="14" rx="3.5" fill="#FFFFFF" stroke="#6EE7B7" strokeWidth="1.4" />
        <rect x="228" y="136" width="14" height="4" rx="1.5" fill="#10B981" fillOpacity="0.65" />
      </g>

      {/* Open Executive Minutes & Statute Book on Desk */}
      <g>
        <rect x="46" y="154" width="96" height="23" rx="4" fill="#047857" />
        <path
          d="M50 151C50 147.5 53 145 56.5 145H93V174H56.5C53 174 50 171.5 50 168V151Z"
          fill="#FFFFFF"
          stroke="#D1FAE5"
          strokeWidth="1.2"
        />
        <path
          d="M138 151C138 147.5 135 145 131.5 145H95V174H131.5C135 174 138 171.5 138 168V151Z"
          fill="#FFFFFF"
          stroke="#D1FAE5"
          strokeWidth="1.2"
        />
        <line x1="94" y1="145" x2="94" y2="174" stroke="#CBD5E1" strokeWidth="1.5" />
        <rect x="57" y="152" width="16" height="3" rx="1.5" fill="#059669" fillOpacity="0.75" />
        <rect x="76" y="152" width="10" height="3" rx="1.5" fill="#F97316" fillOpacity="0.8" />
        <rect x="57" y="159" width="28" height="2.6" rx="1.3" fill="#CBD5E1" />
        <rect x="57" y="165" width="22" height="2.6" rx="1.3" fill="#CBD5E1" />
        <rect x="102" y="152" width="26" height="3" rx="1.5" fill="#94A3B8" fillOpacity="0.6" />
        <rect x="102" y="159" width="20" height="2.6" rx="1.3" fill="#CBD5E1" />
        <rect x="102" y="165" width="24" height="2.6" rx="1.3" fill="#10B981" fillOpacity="0.6" />
      </g>

      {/* Association Official Stamp & Nameplate on Desk */}
      <g>
        <rect
          x="156"
          y="157"
          width="46"
          height="18"
          rx="4.5"
          fill="#FFFFFF"
          stroke="#94A3B8"
          strokeOpacity="0.45"
          strokeWidth="1.4"
        />
        <rect x="163" y="162" width="32" height="4" rx="2" fill="#065F46" />
        <rect x="168" y="168" width="22" height="2.5" rx="1.25" fill="#F97316" fillOpacity="0.85" />
      </g>

      {/* Clean Institutional Desk Surface */}
      <rect
        x="16"
        y="175"
        width="250"
        height="13"
        rx="6.5"
        fill="url(#board-desk-grad)"
        stroke="#10B981"
        strokeOpacity="0.35"
        strokeWidth="1.4"
      />
      <rect x="30" y="188" width="222" height="5" rx="2.5" fill="#047857" fillOpacity="0.12" />
    </svg>
  );
};
