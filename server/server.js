import express from 'express'
import dotenv from 'dotenv'
import dbConnect from './config/db.js'
import router from './routes/photographers.js'
import eventRoutes from "./routes/events.js";
import paymentRoutes from "./routes/payments.js";
import inboundRoutes from "./routes/inbound.js";
import downloadRoutes from "./routes/downloads.js";
import cors from "cors"

dotenv.config()

const port = process.env.PORT || 5000

const app=express()
app.use(cors())
app.use(express.json({limit:"5mb"}))



app.use("/api/photographers", router);
app.use("/api/events", eventRoutes);
app.use("/api/payments", paymentRoutes);
app.use("/api/inbound-email", inboundRoutes);
app.use("/api/downloads", downloadRoutes);

app.get("/",(req,res)=>
{
    res.send("Hello this is from backend ")
})

app.get("/health",(req,res)=>
{
    res.json({ok:true})
})


app.listen(port,()=>
{
    console.log("Server is Started")
    dbConnect()
})