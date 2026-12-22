import nodemailer from "nodemailer";

export type Mail = { to: string; subject: string; text: string; html: string };
export type Mailer = { send(mail: Mail): Promise<void> };


type SmtpConfig = {
  host: string;
  port: number;
  secure: boolean;
  user?: string;
  pass?: string;
  from: string;
}; 

export function createSmtpMailer(cfg:SmtpConfig):Mailer{
    const transport = nodemailer.createTransport({
        host : cfg.host,
        port : cfg.port,
        secure : cfg.secure,
        auth : cfg.user && cfg.pass ? { user : cfg.user , pass : cfg.pass} : undefined,
    });

    return {
        async send(mail){
            await transport.sendMail({
                from : cfg.from,
                ...mail
            });
        }
    };
}