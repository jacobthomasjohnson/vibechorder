import "./globals.css";

export const metadata = {
  title: "VibeChorder",
  description: "AI-driven music composition helper application",
};

export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <body
        className={`antialiased`}
      >
        {children}
      </body>
    </html>
  );
}
